'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  Compass,
  Download,
  MapPin,
  Navigation,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Store,
  Upload,
} from 'lucide-react';
import { Badge, Button, Card, CardContent, Input, Label, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import {
  createDeliveryAreaInputSchema,
  deliveryAreaResponseSchema,
  deliveryCoverageDecisionSchema,
  deliveryAreaShapeSchema,
  deliveryAreaDraftBundleSchema,
  distanceBandWarnings,
  deliveryCoveragePreviewSchema,
  type DeliveryCheckoutSetup,
  type DeliveryAreaInput,
  type DeliveryAreaShape,
  type DeliveryAreaResponse,
} from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import type { MapInteractionGoal } from './area-map';

const AreaMap = dynamic(() => import('./area-map'), {
  ssr: false,
  loading: () => (
    <div className="flex h-[340px] items-center justify-center rounded-xl border border-border bg-muted text-sm text-muted-foreground sm:h-[440px]">
      Carregando mapa interativo…
    </div>
  ),
});

const selectClass =
  'min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

type StoreOriginStatus = 'loading' | 'resolved' | 'missing_address' | 'not_found' | 'unavailable';

type StoreOriginApiResponse = {
  status: 'resolved' | 'missing_address' | 'not_found' | 'unavailable';
  storeName: string | null;
  addressLabel: string | null;
  coordinates: { longitude: number; latitude: number } | null;
  source: string;
  precision: string | null;
};

type ListFilter = 'all' | 'allow' | 'exclude';

const RADIUS_PRESETS = [
  { label: '1 km', meters: 1000 },
  { label: '2 km', meters: 2000 },
  { label: '3 km', meters: 3000 },
  { label: '5 km', meters: 5000 },
  { label: '8 km', meters: 8000 },
] as const;

function formatCurrencyBR(cents: number): string {
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

function formatDistanceLabel(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(1).replace('.', ',')} km`;
  }
  return `${Math.round(meters)} m`;
}

function describeShapeHuman(shape: DeliveryAreaShape): string {
  if (shape.kind === 'radius') return `Raio de ${formatDistanceLabel(shape.radiusMeters)}`;
  if (shape.kind === 'distance_band') {
    return `Faixa de ${formatDistanceLabel(shape.minDistanceMeters)} a ${formatDistanceLabel(shape.maxDistanceMeters)}`;
  }
  if (shape.kind === 'polygon') {
    const count = Math.max(0, (shape.geometry.coordinates[0]?.length ?? 1) - 1);
    return count > 0 ? `Área desenhada (${count} pontos)` : 'Área desenhada no mapa';
  }
  return 'Múltiplas áreas desenhadas';
}

function parseFiniteCoord(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function extractDirectStoreCoords(obj: Record<string, unknown> | null | undefined): [number, number] | null {
  if (!obj) return null;
  const lng = parseFiniteCoord(obj.longitude ?? obj.lng);
  const lat = parseFiniteCoord(obj.latitude ?? obj.lat);
  if (lng === null || lat === null) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return [lng, lat];
}

function formatAddressFromStore(addr: Record<string, unknown> | null | undefined): string | null {
  if (!addr) return null;
  const street = typeof addr.street === 'string' ? addr.street.trim() : '';
  const number = typeof addr.number === 'string' ? addr.number.trim() : '';
  const neighborhood = typeof addr.neighborhood === 'string' ? addr.neighborhood.trim() : '';
  const city = typeof addr.city === 'string' ? addr.city.trim() : '';
  const state = typeof addr.state === 'string' ? addr.state.trim().toUpperCase() : '';
  const line1 = street ? (number ? `${street}, ${number}` : street) : '';
  const cityState = city ? (state ? `${city} - ${state}` : city) : '';
  const result = [line1, neighborhood, cityState].filter(Boolean).join(' · ');
  return result || null;
}

export default function DeliveryAreasPage() {
  const { userId, tenantId, storeId, stores, loading, can, catalogEnabled } = useMerchantAdmin();
  if (loading) return <LoadingState message="Carregando áreas da unidade…" />;
  if (!catalogEnabled || !can(Permissions.STORE_SETTINGS_MANAGE) || !storeId) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-sm" role="alert">
        Selecione uma unidade autorizada para gerenciar as áreas de entrega.
      </div>
    );
  }
  return (
    <Editor
      key={`${userId}:${tenantId}:${storeId}`}
      userId={userId}
      tenantId={tenantId}
      storeId={storeId}
      storeName={stores.find((s) => s.id === storeId)?.name || 'Unidade ativa'}
    />
  );
}

function Editor({
  storeName,
  userId,
  tenantId,
  storeId,
}: {
  storeName: string;
  userId: string;
  tenantId: string;
  storeId: string;
}) {
  const [kind, setKind] = React.useState<DeliveryAreaShape['kind']>('radius');
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [effect, setEffect] = React.useState<'allow' | 'exclude'>('allow');
  const [longitude, setLongitude] = React.useState('');
  const [latitude, setLatitude] = React.useState('');
  const [radius, setRadius] = React.useState('3000');
  const [min, setMin] = React.useState('0');
  const [max, setMax] = React.useState('5000');
  const [coordinates, setCoordinates] = React.useState('');
  const [fee, setFee] = React.useState('0,00');
  const [priority, setPriority] = React.useState('0');
  const [active, setActive] = React.useState(true);
  const [confirmed, setConfirmed] = React.useState(false);

  const [drafts, setDrafts] = React.useState<DeliveryAreaInput[]>([]);
  const [editing, setEditing] = React.useState<number | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const [saved, setSaved] = React.useState<DeliveryAreaResponse[]>([]);
  const [selected, setSelected] = React.useState<DeliveryAreaResponse | null>(null);
  const [checkoutCoverage, setCheckoutCoverage] = React.useState<Partial<DeliveryCheckoutSetup>>({});
  const geographicCheckout = checkoutCoverage.method === 'distance_map';
  const [testDistance, setTestDistance] = React.useState<number|null>(null);
  const [testAddress, setTestAddress] = React.useState({zipCode:'', street:'', number:'', neighborhood:'', city:'', state:''});
  const [offset, setOffset] = React.useState(0);
  const [total, setTotal] = React.useState(0);
  const [available, setAvailable] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);

  const [listFilter, setListFilter] = React.useState<ListFilter>('all');
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  const [pointLng, setPointLng] = React.useState('');
  const [pointLat, setPointLat] = React.useState('');
  const [interactionGoal, setInteractionGoal] = React.useState<MapInteractionGoal>('navigate');
  const [decision, setDecision] = React.useState<
    ReturnType<typeof deliveryCoverageDecisionSchema.parse> | null
  >(null);

  const [storeCenter, setStoreCenter] = React.useState<[number, number] | null>(null);
  const [storeOriginStatus, setStoreOriginStatus] = React.useState<StoreOriginStatus>('loading');
  const [storeAddressLabel, setStoreAddressLabel] = React.useState<string | null>(null);

  const centerManuallySetRef = React.useRef(false);

  const creationKey = `delivery-area-intents-v1:${userId}:${tenantId}:${storeId}`;
  const legacyKey = `delivery-area-pending:${userId}:${tenantId}:${storeId}`;
  type CreateIntent = { key: string; area: DeliveryAreaInput };
  const [intents, setIntents] = React.useState<CreateIntent[]>([]);
  const [legacyPending, setLegacyPending] = React.useState(false);
  const currentIntent = React.useRef<string | null>(null);
  const draftIntentKeys = React.useRef<Record<number, string>>({});

  function readIntents(): CreateIntent[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(creationKey) || '[]');
      return Array.isArray(parsed)
        ? parsed.filter(
            (x: any) => typeof x?.key === 'string' && createDeliveryAreaInputSchema.safeParse(x?.area).success,
          )
        : [];
    } catch {
      return [];
    }
  }

  function writeIntents(next: CreateIntent[]) {
    localStorage.setItem(creationKey, JSON.stringify(next));
    setIntents(next);
  }

  function removeDraft(index: number) {
    setDrafts((items) => items.filter((_, i) => i !== index));
    draftIntentKeys.current = Object.fromEntries(
      Object.entries(draftIntentKeys.current).flatMap(([i, value]) =>
        Number(i) === index ? [] : [[Number(i) > index ? Number(i) - 1 : Number(i), value]],
      ),
    );
  }

  React.useEffect(() => {
    setIntents(readIntents());
    setLegacyPending(localStorage.getItem(legacyKey) === 'pending');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationKey, legacyKey]);

  const revision = React.useRef(0);
  function markChanged() {
    revision.current++;
    setDirty(true);
    setNotice('');
  }

  const alive = React.useRef(true);
  const pending = React.useRef(new Set<AbortController>());
  React.useEffect(() => {
    alive.current = true;
    const requests = pending.current;
    return () => {
      alive.current = false;
      requests.forEach((c) => c.abort());
      requests.clear();
    };
  }, []);

  // Carrega áreas cadastradas e status do simulador
  React.useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setAvailable(false);
    Promise.all([
      apiClient<{ items: unknown[]; total: number }>(`/delivery-areas?limit=20&offset=${offset}`, {
        tenantId,
        storeId,
        signal: c.signal,
      }),
      apiClient<DeliveryCheckoutSetup>('/delivery-areas/mode', {
        tenantId,
        storeId,
        signal: c.signal,
      }),
    ])
      .then(([list, current]) => {
        if (c.signal.aborted) return;
        setSaved(list.items.map((item) => deliveryAreaResponseSchema.parse(item)));
        setTotal(list.total);
        setCheckoutCoverage(current);
        setAvailable(true);
        setError('');
      })
      .catch(() => {
        if (!c.signal.aborted) {
          setSaved([]);
          setError('Não foi possível carregar as áreas desta unidade. Tente novamente.');
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [tenantId, storeId, offset, refresh]);

  // Obtém Latitude e Longitude automaticamente a partir do endereço da loja
  React.useEffect(() => {
    const c = new AbortController();
    setStoreOriginStatus('loading');

    async function geocodeNominatimProgressive(addr: Record<string, unknown> | null | undefined) {
      if (!addr) return null;
      const street = typeof addr.street === 'string' ? addr.street.trim() : '';
      const number = typeof addr.number === 'string' ? addr.number.trim() : '';
      const neighborhood = typeof addr.neighborhood === 'string' ? addr.neighborhood.trim() : '';
      const city = typeof addr.city === 'string' ? addr.city.trim() : '';
      const state = typeof addr.state === 'string' ? addr.state.trim().toUpperCase() : '';
      const zipCode = typeof addr.zipCode === 'string' ? addr.zipCode.trim() : '';

      const queries = [
        [street, number, neighborhood, city, state, zipCode, 'Brasil'].filter(Boolean).join(', '),
        [street, city, state, 'Brasil'].filter(Boolean).join(', '),
        [neighborhood, city, state, 'Brasil'].filter(Boolean).join(', '),
        [city, state, 'Brasil'].filter(Boolean).join(', '),
      ].filter((q, idx, arr) => q && q !== 'Brasil' && arr.indexOf(q) === idx);

      for (const query of queries) {
        if (c.signal.aborted) return null;
        try {
          const res = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(query)}`,
            { signal: c.signal },
          );
          if (!res.ok || c.signal.aborted) continue;
          const items = await res.json().catch(() => []);
          const first = Array.isArray(items) ? items[0] : null;
          const lng = parseFiniteCoord(first?.lon);
          const lat = parseFiniteCoord(first?.lat);
          if (lng !== null && lat !== null) return [lng, lat] as [number, number];
        } catch {
          if (c.signal.aborted) return null;
        }
      }
      return null;
    }

    async function resolveOrigin() {
      try {
        const origin = await apiClient<StoreOriginApiResponse>('/delivery-areas/store-origin', {
          tenantId,
          storeId,
          signal: c.signal,
        });
        if (c.signal.aborted) return;
        if (origin.addressLabel) setStoreAddressLabel(origin.addressLabel);
        if (origin.status === 'resolved' && origin.coordinates) {
          setStoreCenter([origin.coordinates.longitude, origin.coordinates.latitude]);
          setStoreOriginStatus('resolved');
          return;
        }
        if (origin.status === 'missing_address') {
          setStoreOriginStatus('missing_address');
          return;
        }
        if (origin.source !== 'unconfigured') {
          setStoreOriginStatus(origin.status === 'not_found' ? 'not_found' : 'unavailable');
          return;
        }
      } catch {
        if (c.signal.aborted) return;
      }

      // Fallback para ambientes onde store-origin ainda não esteja disponível ou Geoapify offline
      try {
        const store = await apiClient<{
          address?: Record<string, unknown> | null;
          settings?: Record<string, unknown> | null;
        }>(`/stores/${storeId}`, { tenantId, storeId, signal: c.signal });
        if (c.signal.aborted || !store) return;

        const label = formatAddressFromStore(store.address);
        if (label) setStoreAddressLabel(label);

        const direct = extractDirectStoreCoords(store.address) || extractDirectStoreCoords(store.settings);
        if (direct) {
          setStoreCenter(direct);
          setStoreOriginStatus('resolved');
          return;
        }

        const addr = store.address;
        const hasAnyAddr = Boolean(
          (typeof addr?.city === 'string' && addr.city.trim()) ||
            (typeof addr?.street === 'string' && addr.street.trim()) ||
            (typeof addr?.zipCode === 'string' && addr.zipCode.trim()),
        );
        if (!hasAnyAddr) {
          setStoreOriginStatus('missing_address');
          return;
        }

        const geocoded = await geocodeNominatimProgressive(addr);
        if (c.signal.aborted) return;
        if (geocoded) {
          setStoreCenter(geocoded);
          setStoreOriginStatus('resolved');
        } else {
          setStoreOriginStatus('not_found');
        }
      } catch {
        if (!c.signal.aborted) {
          setStoreOriginStatus('unavailable');
        }
      }
    }

    void resolveOrigin();
    return () => c.abort();
  }, [tenantId, storeId]);

  // Preenche automaticamente Latitude e Longitude do formulário com a loja ao criar nova área
  React.useEffect(() => {
    if (!storeCenter) return;
    if (!selected && editing === null && !centerManuallySetRef.current) {
      setLongitude(String(storeCenter[0]));
      setLatitude(String(storeCenter[1]));
    }
  }, [storeCenter, selected, editing]);

  React.useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty || drafts.length) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, drafts.length]);

  React.useEffect(() => {
    const guard = (e: Event) => {
      if (
        (dirty || drafts.length || busy) &&
        !window.confirm(
          busy
            ? 'Há um salvamento em andamento nesta unidade. Deseja trocar mesmo assim?'
            : 'Você tem alterações ou rascunhos não salvos nesta unidade. Deseja continuar?',
        )
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener('saas:before-context-change', guard);
    return () => window.removeEventListener('saas:before-context-change', guard);
  }, [dirty, drafts.length, busy]);

  React.useEffect(() => {
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (
        (dirty || drafts.length) &&
        link &&
        !window.confirm('Você tem alterações ou rascunhos não salvos nesta página. Deseja sair mesmo assim?')
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    document.addEventListener('click', leave, true);
    return () => document.removeEventListener('click', leave, true);
  }, [dirty, drafts.length]);

  function shape(): DeliveryAreaShape {
    if (kind === 'polygon' || kind === 'multipolygon') {
      return deliveryAreaShapeSchema.parse({ kind, geometry: JSON.parse(coordinates) });
    }
    if (!longitude.trim() || !latitude.trim()) {
      throw new Error('Localize o endereço da loja ou marque o centro no mapa antes de continuar.');
    }
    return deliveryAreaShapeSchema.parse({
      kind,
      center: {
        longitude: Number(longitude),
        latitude: Number(latitude),
      },
      ...(kind === 'radius'
        ? { radiusMeters: Number(radius) }
        : { minDistanceMeters: Number(min), maxDistanceMeters: Number(max) }),
    });
  }

  const preview = React.useMemo(() => {
    try {
      return shape();
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, longitude, latitude, radius, min, max, coordinates]);

  const testPointCoordinates = React.useMemo<[number, number] | null>(
    () =>
      pointLng.trim() &&
      pointLat.trim() &&
      Number.isFinite(Number(pointLng)) &&
      Number.isFinite(Number(pointLat))
        ? [Number(pointLng), Number(pointLat)]
        : null,
    [pointLng, pointLat],
  );

  function buildArea(): DeliveryAreaInput {
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error('Informe um nome para identificar esta área.');
    if (effect === 'allow' && !/^\d+(?:[,.]\d{1,2})?$/.test(fee.trim())) {
      throw new Error('Informe a taxa de entrega em reais (ex.: 8,50).');
    }
    const feeNormalized = effect === 'exclude' ? '0.00' : fee.trim().replace(',', '.');
    const [whole, decimal = ''] = feeNormalized.split('.');
    return createDeliveryAreaInputSchema.parse({
      name: trimmedName,
      description: description.trim() || null,
      effect,
      shape: shape(),
      feeCents: effect === 'exclude' ? 0 : Number(whole) * 100 + Number(decimal.padEnd(2, '0')),
      priority: Number(priority || 0),
      active,
      exclusionConfirmed: confirmed,
    });
  }

  function friendlyMessage(e: unknown): string {
    if (e instanceof SyntaxError) {
      return 'Desenhe a região no mapa ou revise as coordenadas em Opções avançadas.';
    }
    if (e instanceof Error && 'issues' in e) {
      return (e as { issues: { message: string }[] }).issues.map((i) => i.message).join(' ');
    }
    return e instanceof Error ? e.message : 'Revise os dados informados.';
  }

  function validateDraft() {
    try {
      const area = buildArea();
      setDrafts((items) =>
        editing === null ? [...items, area] : items.map((item, index) => (index === editing ? area : item)),
      );
      if (editing === null) {
        if (currentIntent.current) draftIntentKeys.current[drafts.length] = currentIntent.current;
        setEditing(drafts.length);
      }
      setDirty(false);
      setError('');
      setNotice('Rascunho validado e salvo temporariamente nesta sessão.');
    } catch (e) {
      setNotice('');
      setError(friendlyMessage(e));
    }
  }

  function restoreShape(previous: DeliveryAreaShape | null) {
    if (!previous) {
      setKind('radius');
      setCoordinates('');
      centerManuallySetRef.current = false;
      setLongitude(storeCenter ? String(storeCenter[0]) : '');
      setLatitude(storeCenter ? String(storeCenter[1]) : '');
      setRadius('3000');
      setMin('0');
      setMax('5000');
      return;
    }
    setKind(previous.kind);
    if ('geometry' in previous) {
      setCoordinates(JSON.stringify(previous.geometry, null, 2));
    } else {
      setCoordinates('');
      centerManuallySetRef.current = true;
      setLongitude(String(previous.center.longitude));
      setLatitude(String(previous.center.latitude));
      if (previous.kind === 'radius') setRadius(String(previous.radiusMeters));
      else {
        setMin(String(previous.minDistanceMeters));
        setMax(String(previous.maxDistanceMeters));
      }
    }
  }

  function loadAreaIntoEditor(
    area: DeliveryAreaInput,
    index: number | null,
    persisted: DeliveryAreaResponse | null = null,
  ) {
    if (dirty && !window.confirm('Descartar as alterações não salvas desta área?')) return false;
    currentIntent.current = index === null ? null : draftIntentKeys.current[index] || null;
    setEditing(index);
    setSelected(persisted);
    setName(area.name);
    setDescription(area.description ?? '');
    setEffect(area.effect);
    setKind(area.shape.kind);
    setFee((area.feeCents / 100).toFixed(2).replace('.', ','));
    setPriority(String(area.priority));
    setActive(area.active);
    setConfirmed(area.effect === 'exclude' && area.active && Boolean(persisted));
    setInteractionGoal('navigate');

    if ('geometry' in area.shape) {
      setCoordinates(JSON.stringify(area.shape.geometry, null, 2));
      if (area.shape.kind === 'multipolygon') setAdvancedOpen(true);
    } else {
      setCoordinates('');
      centerManuallySetRef.current = true;
      setLongitude(String(area.shape.center.longitude));
      setLatitude(String(area.shape.center.latitude));
      if (area.shape.kind === 'radius') setRadius(String(area.shape.radiusMeters));
      else {
        setMin(String(area.shape.minDistanceMeters));
        setMax(String(area.shape.maxDistanceMeters));
      }
    }
    setError('');
    setNotice('');
    setDirty(false);
    return true;
  }

  function resetToNewArea() {
    if (dirty && !window.confirm('Descartar as alterações não salvas desta área?')) return;
    currentIntent.current = null;
    centerManuallySetRef.current = false;
    setEditing(null);
    setSelected(null);
    setName('');
    setDescription('');
    setEffect('allow');
    setKind('radius');
    setCoordinates('');
    setLongitude(storeCenter ? String(storeCenter[0]) : '');
    setLatitude(storeCenter ? String(storeCenter[1]) : '');
    setRadius('3000');
    setMin('0');
    setMax('5000');
    setFee('0,00');
    setPriority('0');
    setActive(true);
    setConfirmed(false);
    setInteractionGoal('navigate');
    setError('');
    setNotice('');
    setDirty(false);
  }

  function switchKind(nextKind: DeliveryAreaShape['kind']) {
    setKind(nextKind);
    if ((nextKind === 'radius' || nextKind === 'distance_band') && (!longitude.trim() || !latitude.trim()) && storeCenter) {
      centerManuallySetRef.current = false;
      setLongitude(String(storeCenter[0]));
      setLatitude(String(storeCenter[1]));
    }
    if (nextKind === 'polygon' || nextKind === 'multipolygon') {
      setInteractionGoal('navigate');
    }
    markChanged();
  }

  function useStoreAsCenter() {
    if (!storeCenter) return;
    centerManuallySetRef.current = false;
    setLongitude(String(storeCenter[0]));
    setLatitude(String(storeCenter[1]));
    setInteractionGoal('navigate');
    markChanged();
  }

  function exportDrafts() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ format: '03c4-local-drafts-v1', drafts }, null, 2)], {
        type: 'application/json',
      }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'areas-entrega-backup.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  async function importDrafts(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > 512000) throw new Error('O arquivo excede 500 KB.');
      const imported = deliveryAreaDraftBundleSchema.parse(JSON.parse(await file.text())).drafts;
      if ((dirty || drafts.length) && !window.confirm('Substituir os rascunhos desta sessão pelo arquivo?')) return;
      setDrafts(imported);
      draftIntentKeys.current = {};
      currentIntent.current = null;
      setEditing(null);
      setSelected(null);
      setActive(false);
      setConfirmed(false);
      setDirty(false);
      setError('');
      setNotice('Backup importado nesta sessão. Áreas bloqueadas importadas precisam de confirmação para ativar.');
    } catch {
      setError('Não foi possível importar o arquivo. Verifique se é um backup válido.');
    }
  }

  const inFlight = React.useRef(false);
  async function action(fn: (signal: AbortSignal) => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    const c = new AbortController();
    pending.current.add(c);
    try {
      await fn(c.signal);
    } catch (e) {
      if (alive.current && !c.signal.aborted) setError(friendlyMessage(e));
    } finally {
      pending.current.delete(c);
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function saveArea() {
    await action(async (signal) => {
      const area = structuredClone(buildArea());
      const submittedRevision = revision.current;
      const existing = selected;
      let key: string | null = null;

      if (!existing) {
        const stored = readIntents();
        const previous = stored.find((x) => x.key === currentIntent.current);
        if (previous && JSON.stringify(previous.area) !== JSON.stringify(area)) {
          throw new Error(
            'Há um envio pendente anterior para esta criação. Confirme-o no alerta acima antes de salvar outro.',
          );
        }
        key = previous?.key || crypto.randomUUID();
        currentIntent.current = key;
        if (editing !== null) draftIntentKeys.current[editing] = key;
        if (!previous) writeIntents([...stored, { key, area }]);
      }

      let result: unknown;
      try {
        result = await apiClient<unknown>(existing ? `/delivery-areas/${existing.id}` : '/delivery-areas', {
          method: existing ? 'PATCH' : 'POST',
          tenantId,
          storeId,
          signal,
          headers: key ? { 'Idempotency-Key': key } : undefined,
          body: JSON.stringify(existing ? { expectedVersion: existing.version, area } : area),
        });
      } catch (e) {
        const status = typeof e === 'object' && e !== null && 'status' in e ? Number(e.status) : 0;
        if (key && [400, 401, 403, 404, 422].includes(status)) {
          writeIntents(readIntents().filter((x) => x.key !== key));
          currentIntent.current = null;
        }
        throw e;
      }

      const savedArea = deliveryAreaResponseSchema.parse(result);
      if (!alive.current || signal.aborted) return;

      if (key) {
        writeIntents(readIntents().filter((x) => x.key !== key));
        currentIntent.current = null;
      }
      setSelected(savedArea);
      if (editing !== null) removeDraft(editing);
      setEditing(null);
      const changedSince = revision.current !== submittedRevision;
      setDirty(changedSince);
      setNotice(
        changedSince
          ? 'Área salva! Suas alterações feitas durante o salvamento continuam prontas para enviar.'
          : `Área "${savedArea.area.name}" salva na unidade.`,
      );
      setRefresh((x) => x + 1);
    });
  }

  async function recoverIntent(intent: CreateIntent) {
    await action(async (signal) => {
      const savedArea = deliveryAreaResponseSchema.parse(
        await apiClient<unknown>('/delivery-areas', {
          method: 'POST',
          tenantId,
          storeId,
          signal,
          headers: { 'Idempotency-Key': intent.key },
          body: JSON.stringify(intent.area),
        }),
      );
      if (!alive.current || signal.aborted) return;
      writeIntents(readIntents().filter((x) => x.key !== intent.key));
      const draftIndex = Object.entries(draftIntentKeys.current).find(([, key]) => key === intent.key)?.[0];
      if (draftIndex !== undefined) {
        const index = Number(draftIndex);
        removeDraft(index);
        if (editing !== null && editing > index) setEditing(editing - 1);
        else if (editing === index) setEditing(null);
      }
      if (currentIntent.current === intent.key) {
        currentIntent.current = null;
        setSelected(savedArea);
      }
      setNotice(`Área "${savedArea.area.name}" confirmada e recuperada na unidade.`);
      setRefresh((x) => x + 1);
    });
  }

  async function reloadSelected() {
    if (!selected) return;
    await action(async (signal) => {
      const result = deliveryAreaResponseSchema.parse(
        await apiClient<unknown>(`/delivery-areas/${selected.id}`, { tenantId, storeId, signal }),
      );
      if (alive.current && !signal.aborted && loadAreaIntoEditor(result.area, null, result)) {
        setNotice('Dados atualizados da área carregados.');
      }
    });
  }

  async function activateMethod(method: 'distance_map' | 'neighborhood') {
    if (!window.confirm(method === 'distance_map'
      ? 'Usar as áreas ativas para calcular as próximas entregas do cardápio?'
      : 'Usar os bairros e as taxas cadastradas para as próximas entregas?')) return;
    await action(async (signal) => {
      const result = await apiClient<DeliveryCheckoutSetup>('/delivery-areas/checkout-method', {
        method: 'PUT', tenantId, storeId, signal,
        body: JSON.stringify({ method, confirmed: true }),
      });
      if (alive.current && !signal.aborted) {
        setCheckoutCoverage(result);
        setRefresh((x) => x + 1);
        setNotice(result.deliveryEnabled ? 'Forma de entrega atualizada no cardápio.' : 'Forma de entrega configurada. Habilite a entrega em Atendimento e entrega.');
      }
    });
  }

  async function previewAddress() {
    setDecision(null);
    await action(async (signal) => {
      const {state, ...address} = testAddress;
      const data = await apiClient<unknown>('/delivery-areas/preview-address', {
        method:'POST', tenantId, storeId, signal,
        body: JSON.stringify({...address, ...(state.trim() ? {state} : {})}),
      });
      if (alive.current && !signal.aborted) { const preview=deliveryCoveragePreviewSchema.parse(data); setDecision(preview.coverage); setTestDistance(preview.distanceFromAreaCenterMeters); }
    });
  }

  async function testPoint(customLng?: number, customLat?: number) {
    const lngValue = customLng !== undefined ? String(customLng) : pointLng;
    const latValue = customLat !== undefined ? String(customLat) : pointLat;
    await action(async (signal) => {
      if (!lngValue.trim() || !latValue.trim()) {
        throw new Error('Clique em "Selecionar ponto no mapa" para escolher onde testar a entrega.');
      }
      const data = await apiClient<unknown>('/delivery-areas/preview-point', {
        method: 'POST',
        tenantId,
        storeId,
        signal,
        body: JSON.stringify({ longitude: Number(lngValue), latitude: Number(latValue) }),
      });
      if (alive.current && !signal.aborted) {
        const preview=deliveryCoveragePreviewSchema.parse(data);
        setDecision(preview.coverage); setTestDistance(preview.distanceFromAreaCenterMeters);
      }
    });
  }

  const filteredSaved = React.useMemo(() => {
    if (listFilter === 'all') return saved;
    return saved.filter((item) => item.area.effect === listFilter);
  }, [saved, listFilter]);

  const activeAllowCount = React.useMemo(
    () => saved.filter((item) => item.area.active && item.area.effect === 'allow').length,
    [saved],
  );
  const activeExcludeCount = React.useMemo(
    () => saved.filter((item) => item.area.active && item.area.effect === 'exclude').length,
    [saved],
  );

  const isCenterOnStore = React.useMemo(() => {
    if (!storeCenter || !longitude.trim() || !latitude.trim()) return false;
    return (
      Math.abs(Number(longitude) - storeCenter[0]) < 1e-5 &&
      Math.abs(Number(latitude) - storeCenter[1]) < 1e-5
    );
  }, [storeCenter, longitude, latitude]);

  const drawnVertexCount = React.useMemo(() => {
    if (preview?.kind === 'polygon') {
      return Math.max(0, (preview.geometry.coordinates[0]?.length ?? 1) - 1);
    }
    return 0;
  }, [preview]);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={`Configurações · ${storeName}`}
        title="Áreas de entrega"
        description="Configure no mapa onde sua loja entrega, as taxas por região e áreas com restrição."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/settings/store"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-accent"
            >
              <Store className="h-4 w-4 text-orange-600 dark:text-orange-400" aria-hidden="true" />
              Endereço da loja
            </Link>
            <Link
              href="/deliveries"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-accent"
            >
              <Navigation className="h-4 w-4" aria-hidden="true" />
              Central de entregas
            </Link>
            <Button type="button" size="sm" className="min-h-10 gap-1.5" disabled={busy} onClick={resetToNewArea}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nova área
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Como você cobra a entrega?</h2>
            {available && <Badge variant={checkoutCoverage.method && checkoutCoverage.deliveryEnabled ? 'default' : 'outline'}>
              {checkoutCoverage.method && checkoutCoverage.deliveryEnabled ? 'Entrega configurada' : 'Configuração pendente'}
            </Badge>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-border p-4">
              <p className="font-semibold">Por distância ou mapa {geographicCheckout && '· Em uso'}</p>
              <p className="text-sm text-muted-foreground">Calcule a taxa pelo endereço do cliente. Cadastre as áreas abaixo e teste a cobertura.</p>
              {checkoutCoverage.hasActiveLegacyZones && <p className="text-sm text-muted-foreground">Há bairros ativos. Desative-os em Atendimento e entrega antes de mudar a forma de cálculo.</p>}
              <Button disabled={!available || busy || geographicCheckout || !checkoutCoverage.hasActiveDeliveryAreas || checkoutCoverage.hasActiveLegacyZones !== false} onClick={() => void activateMethod('distance_map')}>
                {geographicCheckout ? 'Forma escolhida' : 'Usar distância ou mapa'}
              </Button>
            </div>
            <div className="space-y-3 rounded-xl border border-border p-4">
              <p className="font-semibold">Por bairros ou regiões {checkoutCoverage.method === 'neighborhood' && '· Em uso'}</p>
              <p className="text-sm text-muted-foreground">O cliente escolhe um bairro com a taxa cadastrada.</p>
              <Link className="block text-sm text-primary underline" href="/settings/orders">Configurar bairros e regiões</Link>
              <Button variant="outline" disabled={!available || busy || !checkoutCoverage.hasActiveLegacyZones || checkoutCoverage.method === 'neighborhood'} onClick={() => void activateMethod('neighborhood')}>Usar bairros ou regiões</Button>
            </div>
          </div>
          {available && checkoutCoverage.deliveryEnabled === false && <p className="text-sm">A modalidade entrega está desligada. <Link className="text-primary underline" href="/settings/orders">Habilitar em Atendimento e entrega</Link>.</p>}
          {distanceBandWarnings(saved.map(item => item.area)).map((warning,index) => (
            <p key={index} role="status" className="rounded-lg border border-amber-500/40 p-3 text-sm">
              {warning.kind === 'gap' ? 'Possível intervalo sem faixa cadastrada' : 'Faixas sobrepostas'}: {warning.from / 1000} a {warning.to / 1000} km, considerando faixas ativas de mesmo centro nesta página. Outras áreas podem mudar a cobertura; teste um endereço.
            </p>
          ))}
        </CardContent>
      </Card>

      {/* Faixa de resumo rápido */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Áreas de entrega ativas</p>
            <p className="text-base font-semibold">{activeAllowCount}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-red-600 dark:text-red-400">
            <Ban className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Regiões bloqueadas ativas</p>
            <p className="text-base font-semibold">{activeExcludeCount}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              storeOriginStatus === 'resolved'
                ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            }`}
          >
            <MapPin className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">Localização da loja</p>
            {storeOriginStatus === 'loading' && (
              <p className="truncate text-sm font-medium">Localizando endereço…</p>
            )}
            {storeOriginStatus === 'resolved' && (
              <p className="truncate text-sm font-medium" title={storeAddressLabel || undefined}>
                {storeAddressLabel || 'Pino fixado no mapa'}
              </p>
            )}
            {storeOriginStatus === 'missing_address' && (
              <Link href="/settings/store" className="text-sm font-medium text-primary underline">
                Cadastrar endereço da loja
              </Link>
            )}
            {(storeOriginStatus === 'not_found' || storeOriginStatus === 'unavailable') && (
              <Link href="/settings/store" className="text-sm font-medium text-amber-700 underline dark:text-amber-400">
                Revisar endereço da loja
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Alertas de recuperação somente quando existirem pendências reais */}
      {legacyPending && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <p>
            Há uma criação anterior aguardando confirmação. Confira a lista antes de criar novamente.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (window.confirm('Você já conferiu o resultado da criação anterior?')) {
                localStorage.removeItem(legacyKey);
                setLegacyPending(false);
              }
            }}
          >
            Já conferi
          </Button>
        </div>
      )}

      {intents.length > 0 && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Envios interrompidos aguardando confirmação</span>
          </div>
          <div className="space-y-2">
            {intents.map((intent) => (
              <div key={intent.key} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Área <strong>{intent.area.name}</strong>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void recoverIntent(intent)}
                >
                  Confirmar envio pendente
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Workspace principal: Lista escaneável + Estúdio de Mapa & Formulário */}
      <div className="grid min-w-0 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* Coluna Esquerda: Minhas Áreas */}
        <Card className="h-fit">
          <CardContent className="space-y-4 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Áreas da unidade</h2>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0"
                title="Atualizar lista"
                aria-label="Atualizar lista de áreas"
                onClick={() => setRefresh((x) => x + 1)}
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </Button>
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              {(
                [
                  ['all', 'Todas'],
                  ['allow', 'Entrega'],
                  ['exclude', 'Bloqueio'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setListFilter(value)}
                  className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    listFilter === value
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {loading && <p className="text-sm text-muted-foreground">Carregando áreas…</p>}

            {available && !loading && filteredSaved.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                {saved.length === 0
                  ? 'Nenhuma área cadastrada ainda. Use o mapa ou o formulário ao lado para criar a primeira.'
                  : 'Nenhuma área encontrada neste filtro.'}
              </div>
            )}

            <div className="space-y-2">
              {filteredSaved.map((item) => {
                const isSelected = selected?.id === item.id;
                const isExclude = item.area.effect === 'exclude';
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={busy}
                    onClick={() => loadAreaIntoEditor(item.area, null, item)}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      isSelected
                        ? 'border-primary bg-primary/5 ring-1 ring-primary'
                        : 'border-border bg-background hover:bg-accent/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full ${
                            isExclude ? 'bg-red-600' : 'bg-emerald-600'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-semibold">{item.area.name}</span>
                      </div>
                      <Badge variant={item.area.active ? 'default' : 'outline'} className="shrink-0 text-[11px]">
                        {item.area.active ? 'Ativa' : 'Pausada'}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2 pl-4 text-xs text-muted-foreground">
                      <span className="truncate">{describeShapeHuman(item.area.shape)}</span>
                      <span className="shrink-0 font-medium text-foreground">
                        {isExclude ? 'Bloqueada' : formatCurrencyBR(item.area.feeCents)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {total > 20 && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - 20))}
                >
                  Anterior
                </Button>
                <span className="text-xs text-muted-foreground">
                  {offset + 1}–{Math.min(offset + 20, total)} de {total}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset + 20 >= total || loading}
                  onClick={() => setOffset(offset + 20)}
                >
                  Próxima
                </Button>
              </div>
            )}

            {/* Rascunhos temporários só aparecem se existirem */}
            {drafts.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Rascunhos desta sessão ({drafts.length})
                </p>
                {drafts.map((area, i) => (
                  <button
                    key={i}
                    type="button"
                    disabled={busy}
                    onClick={() => loadAreaIntoEditor(area, i)}
                    className={`w-full rounded-xl border p-2.5 text-left text-sm transition-colors ${
                      editing === i
                        ? 'border-amber-500 bg-amber-500/10'
                        : 'border-dashed border-amber-500/50 bg-background hover:bg-accent/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{area.name}</span>
                      <Badge variant="outline" className="text-[11px]">
                        Rascunho
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {area.effect === 'exclude' ? 'Bloqueio' : formatCurrencyBR(area.feeCents)} ·{' '}
                      {describeShapeHuman(area.shape)}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Coluna Direita: Mapa + Editor + Simulador */}
        <div className="min-w-0 space-y-5">
          <Card>
            <CardContent className="p-4">
              <AreaMap
                geometry={preview}
                areas={drafts}
                saved={saved}
                selectedId={selected?.id}
                previewEffect={effect}
                previewActive={active}
                interactionGoal={interactionGoal}
                onInteractionGoalChange={setInteractionGoal}
                point={testPointCoordinates}
                storeCenter={storeCenter}
                storeName={storeName}
                storeAddressLabel={storeAddressLabel}
                canPickCenter={kind === 'radius' || kind === 'distance_band'}
                onPoint={(lng, lat) => {
                  if (interactionGoal === 'pick-test') {
                    setPointLng(String(lng));
                    setPointLat(String(lat));
                    setDecision(null);
                    setInteractionGoal('navigate');
                    void testPoint(lng, lat);
                  } else if (interactionGoal === 'pick-center') {
                    centerManuallySetRef.current = true;
                    setLongitude(String(lng));
                    setLatitude(String(lat));
                    setInteractionGoal('navigate');
                    markChanged();
                  }
                }}
                onPolygon={(geo) => {
                  setKind('polygon');
                  setCoordinates(JSON.stringify(geo, null, 2));
                  markChanged();
                }}
                onRestoreShape={restoreShape}
                onSelectSavedArea={(item) => loadAreaIntoEditor(item.area, null, item)}
                onMapUnavailable={() => setAdvancedOpen(true)}
              />
            </CardContent>
          </Card>

          {/* Editor Guiado da Área */}
          <Card>
            <CardContent className="p-4 sm:p-6">
              <form
                className="space-y-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveArea();
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold">
                      {selected ? `Editando: ${selected.area.name}` : 'Configurar área de entrega'}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Defina o nome, o alcance no mapa e o valor cobrado do cliente.
                    </p>
                  </div>
                  {selected && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      disabled={busy}
                      onClick={resetToNewArea}
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      Criar outra área
                    </Button>
                  )}
                </div>

                {error && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {error}
                  </p>
                )}
                {notice && (
                  <p
                    role="status"
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300"
                  >
                    {notice}
                  </p>
                )}

                {/* Nome e Finalidade */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="area-name">Nome da área</Label>
                    <Input
                      id="area-name"
                      placeholder="Ex.: Centro e bairros próximos"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        markChanged();
                      }}
                      required
                      maxLength={100}
                    />
                  </div>
                  <div>
                    <Label htmlFor="area-description">Observação interna (opcional)</Label>
                    <Input
                      id="area-description"
                      placeholder="Ex.: Entregas rápidas até 3 km"
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        markChanged();
                      }}
                      maxLength={500}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Tipo de área</Label>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEffect('allow');
                        setConfirmed(false);
                        markChanged();
                      }}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
                        effect === 'allow'
                          ? 'border-emerald-600 bg-emerald-500/10 ring-1 ring-emerald-600'
                          : 'border-border bg-background hover:bg-accent/50'
                      }`}
                    >
                      <CheckCircle2
                        className={`h-5 w-5 shrink-0 ${
                          effect === 'allow' ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'
                        }`}
                        aria-hidden="true"
                      />
                      <div>
                        <p className="text-sm font-semibold">Entregar nesta área</p>
                        <p className="text-xs text-muted-foreground">Libera pedidos com taxa definida abaixo</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEffect('exclude');
                        setConfirmed(false);
                        markChanged();
                      }}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
                        effect === 'exclude'
                          ? 'border-red-600 bg-red-500/10 ring-1 ring-red-600'
                          : 'border-border bg-background hover:bg-accent/50'
                      }`}
                    >
                      <Ban
                        className={`h-5 w-5 shrink-0 ${
                          effect === 'exclude' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                        }`}
                        aria-hidden="true"
                      />
                      <div>
                        <p className="text-sm font-semibold">Bloquear entregas aqui</p>
                        <p className="text-xs text-muted-foreground">Impede pedidos dentro desta região</p>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Formato no Mapa */}
                <div className="space-y-2">
                  <Label>Como definir o alcance</Label>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      onClick={() => switchKind('radius')}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${
                        kind === 'radius'
                          ? 'border-primary bg-primary/10 font-semibold text-foreground ring-1 ring-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent/50'
                      }`}
                    >
                      <CircleDot className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Raio a partir da loja</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => switchKind('polygon')}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${
                        kind === 'polygon' || kind === 'multipolygon'
                          ? 'border-primary bg-primary/10 font-semibold text-foreground ring-1 ring-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent/50'
                      }`}
                    >
                      <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Desenhar no mapa</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => switchKind('distance_band')}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${
                        kind === 'distance_band'
                          ? 'border-primary bg-primary/10 font-semibold text-foreground ring-1 ring-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent/50'
                      }`}
                    >
                      <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Faixa de distância</span>
                    </button>
                  </div>
                </div>

                {/* Configuração conforme formato escolhido */}
                {kind === 'radius' && (
                  <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <Label htmlFor="area-radius">Alcance do raio (em metros)</Label>
                        <p className="text-xs text-muted-foreground">
                          Equivale a {formatDistanceLabel(Number(radius))}.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {RADIUS_PRESETS.map((preset) => (
                          <button
                            key={preset.meters}
                            type="button"
                            onClick={() => {
                              setRadius(String(preset.meters));
                              markChanged();
                            }}
                            className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                              Number(radius) === preset.meters
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-background hover:bg-accent'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <Input
                      id="area-radius"
                      value={radius}
                      type="number"
                      min={1}
                      max={100000}
                      onChange={(e) => {
                        setRadius(e.target.value);
                        markChanged();
                      }}
                    />

                    {/* Status automático do centro da loja */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" aria-hidden="true" />
                        {storeCenter
                          ? isCenterOnStore
                            ? 'Centro automático definido pelo endereço da loja.'
                            : 'Centro ajustado manualmente no mapa.'
                          : longitude.trim() && latitude.trim()
                            ? 'Centro posicionado no mapa.'
                            : 'Cadastre o endereço da loja ou marque o centro no mapa.'}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {storeCenter && !isCenterOnStore && (
                          <button
                            type="button"
                            className="font-medium text-primary underline"
                            onClick={useStoreAsCenter}
                          >
                            Usar endereço da loja
                          </button>
                        )}
                        <button
                          type="button"
                          className="font-medium text-foreground underline"
                          onClick={() =>
                            setInteractionGoal(interactionGoal === 'pick-center' ? 'navigate' : 'pick-center')
                          }
                        >
                          {interactionGoal === 'pick-center' ? 'Cancelar marcação' : 'Mover centro no mapa'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {kind === 'distance_band' && (
                  <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="area-min">Distância mínima (metros)</Label>
                        <Input
                          id="area-min"
                          value={min}
                          type="number"
                          min={0}
                          onChange={(e) => {
                            setMin(e.target.value);
                            markChanged();
                          }}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">{formatDistanceLabel(Number(min))}</p>
                      </div>
                      <div>
                        <Label htmlFor="area-max">Distância máxima (metros)</Label>
                        <Input
                          id="area-max"
                          value={max}
                          type="number"
                          min={1}
                          max={100000}
                          onChange={(e) => {
                            setMax(e.target.value);
                            markChanged();
                          }}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">{formatDistanceLabel(Number(max))}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" aria-hidden="true" />
                        {storeCenter && isCenterOnStore
                          ? 'Distância medida automaticamente a partir da loja.'
                          : 'Centro de referência definido no mapa.'}
                      </span>
                      <div className="flex gap-2">
                        {storeCenter && !isCenterOnStore && (
                          <button type="button" className="font-medium text-primary underline" onClick={useStoreAsCenter}>
                            Usar endereço da loja
                          </button>
                        )}
                        <button
                          type="button"
                          className="font-medium text-foreground underline"
                          onClick={() =>
                            setInteractionGoal(interactionGoal === 'pick-center' ? 'navigate' : 'pick-center')
                          }
                        >
                          Mover centro no mapa
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {(kind === 'polygon' || kind === 'multipolygon') && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-4 text-sm">
                    <div>
                      <p className="font-medium">
                        {drawnVertexCount > 0
                          ? `Região desenhada no mapa (${drawnVertexCount} pontos)`
                          : 'Nenhuma região desenhada ainda'}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Use o botão <strong>Desenhar área</strong> acima do mapa para marcar os limites desta entrega.
                      </p>
                    </div>
                    {!preview && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setAdvancedOpen(true)}>
                        Informar coordenadas manualmente
                      </Button>
                    )}
                  </div>
                )}

                {/* Taxa e Ativação */}
                <div className="grid gap-4 sm:grid-cols-2 sm:items-end">
                  {effect === 'allow' ? (
                    <div>
                      <Label htmlFor="area-fee">Taxa de entrega (R$)</Label>
                      <Input
                        id="area-fee"
                        inputMode="decimal"
                        placeholder="0,00"
                        value={fee}
                        onChange={(e) => {
                          setFee(e.target.value);
                          markChanged();
                        }}
                      />
                    </div>
                  ) : (
                    <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2.5 text-xs text-red-700 dark:text-red-300">
                      Regiões bloqueadas não cobram taxa e recusam pedidos dentro dos limites definidos.
                    </div>
                  )}

                  <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-input accent-primary"
                      checked={active}
                      onChange={(e) => {
                        setActive(e.target.checked);
                        setConfirmed(false);
                        markChanged();
                      }}
                    />
                    Ativar área para pedidos
                  </label>
                </div>

                {effect === 'exclude' && active && (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-input accent-red-600"
                      checked={confirmed}
                      onChange={(e) => {
                        setConfirmed(e.target.checked);
                        markChanged();
                      }}
                    />
                    Confirmo que esta região deve bloquear qualquer entrega da unidade.
                  </label>
                )}

                {/* Opções avançadas (recolhível por padrão, abre se o mapa não carregar) */}
                <div className="rounded-xl border border-border bg-muted/20">
                  <button
                    type="button"
                    aria-expanded={advancedOpen}
                    onClick={() => setAdvancedOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium text-muted-foreground hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-2">
                      <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                      Opções avançadas (coordenadas manuais, prioridade e backup)
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>

                  {advancedOpen && <div className="space-y-4 border-t border-border p-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="area-priority">Prioridade (maior valor vence em sobreposições)</Label>
                        <Input
                          id="area-priority"
                          type="number"
                          min={-10000}
                          max={10000}
                          value={priority}
                          onChange={(e) => {
                            setPriority(e.target.value);
                            markChanged();
                          }}
                        />
                      </div>
                      <div>
                        <Label htmlFor="area-kind">Formato técnico</Label>
                        <select
                          id="area-kind"
                          className={selectClass}
                          value={kind}
                          onChange={(e) => switchKind(e.target.value as DeliveryAreaShape['kind'])}
                        >
                          <option value="radius">Raio ao redor de um ponto</option>
                          <option value="polygon">Polígono desenhado</option>
                          <option value="distance_band">Faixa de distância</option>
                          <option value="multipolygon">Múltiplos polígonos</option>
                        </select>
                      </div>
                    </div>

                    {kind === 'polygon' || kind === 'multipolygon' ? (
                      <div>
                        <Label htmlFor="area-coordinates">Coordenadas da área (GeoJSON)</Label>
                        <textarea
                          id="area-coordinates"
                          className={`${selectClass} min-h-36 font-mono text-xs`}
                          value={coordinates}
                          onChange={(e) => {
                            setCoordinates(e.target.value);
                            markChanged();
                          }}
                          placeholder='{"type":"Polygon","coordinates":[[[longitude,latitude], ...]]}'
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          Use apenas se precisar colar ou ajustar vértices manualmente sem usar o mapa.
                        </p>
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="area-lng">Longitude do centro</Label>
                          <Input
                            id="area-lng"
                            value={longitude}
                            inputMode="decimal"
                            onChange={(e) => {
                              centerManuallySetRef.current = true;
                              setLongitude(e.target.value);
                              markChanged();
                            }}
                          />
                        </div>
                        <div>
                          <Label htmlFor="area-lat">Latitude do centro</Label>
                          <Input
                            id="area-lat"
                            value={latitude}
                            inputMode="decimal"
                            onChange={(e) => {
                              centerManuallySetRef.current = true;
                              setLatitude(e.target.value);
                              markChanged();
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Backup e rascunhos locais */}
                    <div className="space-y-3 border-t border-border pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Rascunhos e backup local
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={validateDraft}>
                          Salvar rascunho local
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          disabled={!drafts.length}
                          onClick={exportDrafts}
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          Exportar backup
                        </Button>
                      </div>
                      <div>
                        <Label htmlFor="draft-import" className="inline-flex items-center gap-1.5 text-xs">
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          Importar arquivo de backup (.json)
                        </Label>
                        <Input
                          id="draft-import"
                          disabled={busy}
                          type="file"
                          accept="application/json"
                          className="mt-1"
                          onChange={(e) => void importDrafts(e.target.files?.[0])}
                        />
                      </div>
                    </div>
                  </div>}
                </div>

                {/* Ações principais do formulário */}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button type="submit" disabled={!available || busy || !name.trim()} className="min-h-11 gap-2">
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {busy ? 'Salvando…' : selected ? 'Salvar alterações' : 'Salvar área'}
                  </Button>

                  <Button type="button" variant="outline" disabled={busy} onClick={resetToNewArea} className="min-h-11">
                    Limpar formulário
                  </Button>

                  {selected && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void reloadSelected()}
                      className="min-h-11 gap-1.5"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Recarregar versão salva
                    </Button>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Simulador de Cobertura */}
          <Card>
            <CardContent className="space-y-4 p-4 sm:p-5">
              <div>
                <h2 className="text-base font-semibold">Testar cobertura antes de ativar</h2>
                <p className="text-sm text-muted-foreground">Simule um ponto ou endereço sem alterar pedidos nem taxas.</p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {([['zipCode','CEP'],['street','Rua'],['number','Número'],['neighborhood','Bairro'],['city','Cidade'],['state','UF']] as const).map(([key,label]) => (
                  <label key={key} className="space-y-1 text-sm">{label}<Input value={testAddress[key]} onChange={e=>{setTestAddress({...testAddress,[key]:e.target.value});setDecision(null);}} /></label>
                ))}
              </div>
              <Button variant="outline" disabled={!available || busy || !testAddress.zipCode || !testAddress.street || !testAddress.number || !testAddress.neighborhood || !testAddress.city} onClick={()=>void previewAddress()}>Testar endereço</Button>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant={interactionGoal === 'pick-test' ? 'primary' : 'outline'}
                      className="gap-1.5"
                      onClick={() => {
                        setInteractionGoal(interactionGoal === 'pick-test' ? 'navigate' : 'pick-test');
                        setDecision(null);
                      }}
                    >
                      <MapPin className="h-4 w-4" aria-hidden="true" />
                      {interactionGoal === 'pick-test'
                        ? 'Cancelar seleção de ponto'
                        : 'Clicar no mapa para testar'}
                    </Button>

                    {testPointCoordinates && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!available || busy}
                        onClick={() => void testPoint()}
                      >
                        Testar ponto novamente
                      </Button>
                    )}

                  </div>

                  {interactionGoal === 'pick-test' && (
                    <p role="status" className="text-sm font-medium text-primary">
                      Clique em qualquer ponto do mapa acima para simular a entrega.
                    </p>
                  )}

                  {advancedOpen && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="test-lng">Longitude do ponto de teste</Label>
                        <Input
                          id="test-lng"
                          value={pointLng}
                          onChange={(e) => {
                            setPointLng(e.target.value);
                            setDecision(null);
                          }}
                        />
                      </div>
                      <div>
                        <Label htmlFor="test-lat">Latitude do ponto de teste</Label>
                        <Input
                          id="test-lat"
                          value={pointLat}
                          onChange={(e) => {
                            setPointLat(e.target.value);
                            setDecision(null);
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {decision && (
                    <div
                      role="status"
                      className={`flex items-center gap-3 rounded-xl border p-3.5 text-sm ${
                        decision.decision === 'allowed'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                          : decision.decision === 'excluded'
                            ? 'border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-200'
                            : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {decision.decision === 'allowed' ? (
                        <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                      ) : decision.decision === 'excluded' ? (
                        <Ban className="h-5 w-5 shrink-0" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
                      )}
                      <div>
                        {decision.decision === 'allowed' && (
                          <p>
                            <strong>Entrega disponível</strong> pela área <strong>{decision.areaName}</strong> · Taxa de{' '}
                            <strong>{formatCurrencyBR(decision.feeCents)}</strong>{testDistance !== null && ' · ' + (testDistance/1000).toFixed(2).replace('.',',') + ' km do centro da área (em linha reta, aprox.)'}
                          </p>
                        )}
                        {decision.decision === 'excluded' && (
                          <p>
                            <strong>Região bloqueada:</strong> a entrega não é permitida neste endereço.
                          </p>
                        )}
                        {decision.decision === 'outside' && (
                          <p>
                            <strong>Fora da área de entrega:</strong> nenhuma área ativa cobre este ponto.
                          </p>
                        )}
                        {decision.decision === 'disabled' && (
                          <p>Teste de cobertura indisponível.</p>
                        )}
                        {decision.decision === 'unavailable' && (
                          <p>Simulação temporariamente indisponível.</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
