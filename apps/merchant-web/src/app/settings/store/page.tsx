'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Lock,
  MapPin,
  RefreshCw,
  Save,
  ShieldAlert,
  Store,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Label,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { normalizeBrazilianPhone, resolveStorefrontPresentation, type StorefrontPresentation, type StorefrontShowcaseLayout } from '@saas/contracts';
import { formatCNPJ, formatCPF, formatPhoneBR } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

const BRAZILIAN_STATES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA',
  'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN',
  'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

interface StoreAddress {
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
}

interface StoreData {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  phone: string | null;
  document: string | null;
  address: StoreAddress | null;
  status: string;
  created_at: string;
  updated_at: string;
  settings?: { minOrderAmount?: number; defaultPrepTimeMinutes?: number; storefrontPresentation?: StorefrontPresentation } | null;
}

const ADDRESS_KEYS = ['street', 'number', 'complement', 'neighborhood', 'city', 'state', 'zipCode'] as const;

export default function StoreSettingsPage() {
  const { tenantId, storeId, can, reload: reloadShell } = useMerchantAdmin();
  const canEdit = can(Permissions.STORE_UPDATE);

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [conflictError, setConflictError] = React.useState<string | null>(null);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(null);

  // Original snapshot for dirty checking and optimistic locking
  const [originalStore, setOriginalStore] = React.useState<StoreData | null>(null);

  // Form fields (never invent default city or UF)
  const [name, setName] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [document, setDocument] = React.useState('');
  const [street, setStreet] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [complement, setComplement] = React.useState('');
  const [neighborhood, setNeighborhood] = React.useState('');
  const [city, setCity] = React.useState('');
  const [state, setState] = React.useState('');
  const [zipCode, setZipCode] = React.useState('');
  const [minOrder, setMinOrder] = React.useState('0');
  const [prepMinutes, setPrepMinutes] = React.useState('30');
  const [presentation, setPresentation] = React.useState<StorefrontPresentation>(() => resolveStorefrontPresentation(undefined));

  // Monotonic request counters and AbortControllers to reject out-of-order / stale responses
  const activeTenantIdRef = React.useRef<string>('');
  const activeStoreIdRef = React.useRef<string>('');
  const loadSeqRef = React.useRef(0);
  const saveSeqRef = React.useRef(0);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  const saveAbortRef = React.useRef<AbortController | null>(null);

  activeTenantIdRef.current = tenantId;
  activeStoreIdRef.current = storeId;

  const hydrateForm = React.useCallback((data: StoreData) => {
    setOriginalStore(data);
    setName(data.name || '');
    setPhone(data.phone || '');
    setDocument(data.document || '');
    setStreet(data.address?.street || '');
    setNumber(data.address?.number || '');
    setComplement(data.address?.complement || '');
    setNeighborhood(data.address?.neighborhood || '');
    setCity(data.address?.city || '');
    setState(data.address?.state || '');
    setZipCode(data.address?.zipCode || '');
    setMinOrder(String(data.settings?.minOrderAmount ?? 0));
    setPrepMinutes(String(data.settings?.defaultPrepTimeMinutes ?? 30));
    setPresentation(resolveStorefrontPresentation(data.settings?.storefrontPresentation));
  }, []);

  const resetFormFields = React.useCallback(() => {
    setOriginalStore(null);
    setName('');
    setPhone('');
    setDocument('');
    setStreet('');
    setNumber('');
    setComplement('');
    setNeighborhood('');
    setCity('');
    setState('');
    setZipCode('');
    setMinOrder('0');
    setPrepMinutes('30');
    setPresentation(resolveStorefrontPresentation(undefined));
  }, []);

  const loadData = React.useCallback(
    async (targetStoreId: string, targetTenantId?: string) => {
      if (!targetStoreId) return;
      const expectedTenantId = targetTenantId ?? activeTenantIdRef.current;

      // Cancel any in-flight load or save for a previous store/tenant
      loadAbortRef.current?.abort();
      saveAbortRef.current?.abort();
      saveSeqRef.current += 1;
      setSaving(false);

      const controller = new AbortController();
      loadAbortRef.current = controller;
      const seq = ++loadSeqRef.current;

      setLoading(true);
      setError(null);
      setConflictError(null);
      setSuccessMessage(null);
      resetFormFields();

      try {
        const data = await apiClient<StoreData>(`/stores/${targetStoreId}`, {
          tenantId: expectedTenantId || undefined,
          storeId: targetStoreId,
          signal: controller.signal,
        });

        // Strict guard: only apply response if it matches the latest sequence AND active tenant/store
        if (
          controller.signal.aborted ||
          seq !== loadSeqRef.current ||
          activeStoreIdRef.current !== targetStoreId ||
          (expectedTenantId && activeTenantIdRef.current && expectedTenantId !== activeTenantIdRef.current) ||
          data.id !== targetStoreId ||
          (expectedTenantId && data.tenant_id !== expectedTenantId)
        ) {
          return;
        }

        hydrateForm(data);
      } catch (err: any) {
        if (
          controller.signal.aborted ||
          err?.name === 'AbortError' ||
          seq !== loadSeqRef.current ||
          activeStoreIdRef.current !== targetStoreId
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Falha ao carregar dados da unidade.');
      } finally {
        if (!controller.signal.aborted && seq === loadSeqRef.current && activeStoreIdRef.current === targetStoreId) {
          setLoading(false);
        }
      }
    },
    [hydrateForm, resetFormFields]
  );

  // Recarrega sempre que storeId ou tenantId mudar (Store Switching Resilience)
  React.useEffect(() => {
    if (storeId) {
      void loadData(storeId, tenantId);
    } else {
      loadAbortRef.current?.abort();
      saveAbortRef.current?.abort();
      resetFormFields();
      setLoading(false);
    }
    return () => {
      loadAbortRef.current?.abort();
      saveAbortRef.current?.abort();
    };
  }, [storeId, tenantId, loadData, resetFormFields]);

  // Listener para evento customizado de troca de loja
  React.useEffect(() => {
    const handleStoreChange = () => {
      const newStoreId = localStorage.getItem('saas_store_id') || '';
      const newTenantId = localStorage.getItem('saas_tenant_id') || activeTenantIdRef.current;
      if (newStoreId && newStoreId !== activeStoreIdRef.current) {
        activeStoreIdRef.current = newStoreId;
        void loadData(newStoreId, newTenantId);
      }
    };
    window.addEventListener('saas:store-change', handleStoreChange);
    return () => window.removeEventListener('saas:store-change', handleStoreChange);
  }, [loadData]);

  // Format document as CNPJ or CPF on display
  const formattedDocument = React.useMemo(() => {
    const raw = document.replace(/\D/g, '');
    if (raw.length === 11) return formatCPF(raw);
    if (raw.length === 14) return formatCNPJ(raw);
    return document;
  }, [document]);

  // Format phone
  const formattedPhone = React.useMemo(() => {
    return formatPhoneBR(phone);
  }, [phone]);

  // Format CEP (XXXXX-XXX)
  const formatCEP = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 8);
    if (digits.length > 5) {
      return `${digits.slice(0, 5)}-${digits.slice(5)}`;
    }
    return digits;
  };

  // Current trimmed address values from form inputs
  const currentAddressFields = React.useMemo(
    () => ({
      street: street.trim(),
      number: number.trim(),
      complement: complement.trim(),
      neighborhood: neighborhood.trim(),
      city: city.trim(),
      state: state.trim().toUpperCase(),
      zipCode: zipCode.trim(),
    }),
    [street, number, complement, neighborhood, city, state, zipCode]
  );

  // Dirty detection
  const isDirty = React.useMemo(() => {
    if (!originalStore || originalStore.id !== storeId) return false;
    const origDoc = originalStore.document || '';
    const origAddr = originalStore.address || {};
    const addressChanged = ADDRESS_KEYS.some(
      (key) => currentAddressFields[key] !== ((origAddr[key] as string | undefined) || '')
    );
    return (
      name.trim() !== originalStore.name ||
      phone.trim() !== (originalStore.phone || '') ||
      document.trim() !== origDoc ||
      Number(minOrder) !== (originalStore.settings?.minOrderAmount ?? 0) ||
      Number(prepMinutes) !== (originalStore.settings?.defaultPrepTimeMinutes ?? 30) ||
      presentation.showCover !== resolveStorefrontPresentation(originalStore.settings?.storefrontPresentation).showCover ||
      presentation.showcaseLayout !== resolveStorefrontPresentation(originalStore.settings?.storefrontPresentation).showcaseLayout ||
      addressChanged
    );
  }, [originalStore, storeId, name, phone, document, currentAddressFields, minOrder, prepMinutes, presentation]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !isDirty || saving || !originalStore) return;
    if (originalStore.id !== storeId || (tenantId && originalStore.tenant_id !== tenantId)) return;
    const minValue = Number(minOrder), prepValue = Number(prepMinutes);
    if (!minOrder.trim() || !Number.isFinite(minValue) || minValue < 0 || minValue > 1000000 || Math.abs(minValue * 100 - Math.round(minValue * 100)) > 1e-7 || !prepMinutes.trim() || !Number.isInteger(prepValue) || prepValue < 1 || prepValue > 1440) {
      setError('Informe um pedido mínimo válido e preparo entre 1 e 1440 minutos.'); return;
    }

    const trimmedName = name.trim();
    const nameChanged = trimmedName !== originalStore.name;
    if (nameChanged && trimmedName.length < 2) {
      setError('O nome da loja deve ter pelo menos 2 caracteres.');
      return;
    }

    const trimmedPhone = phone.trim();
    const phoneChanged = trimmedPhone !== (originalStore.phone || '');
    if (phoneChanged && normalizeBrazilianPhone(trimmedPhone) === null) {
      setError('Informe um telefone de contato válido com DDD.');
      return;
    }

    const origAddr = originalStore.address || {};
    const addressPatch: Record<string, string | null> = {};
    let addressTouched = false;
    let anyRemainingField = false;

    for (const key of ADDRESS_KEYS) {
      const currVal = currentAddressFields[key];
      const origVal = (origAddr[key] as string | undefined) || '';
      if (currVal !== '') {
        anyRemainingField = true;
      }
      if (currVal !== origVal) {
        addressTouched = true;
        addressPatch[key] = currVal === '' ? null : currVal;
      }
    }

    if (addressTouched && anyRemainingField && (!currentAddressFields.city || !currentAddressFields.state)) {
      setError('Endereço incompleto: cidade e UF são obrigatórias quando o endereço é informado.');
      return;
    }

    const targetStoreId = originalStore.id;
    const targetTenantId = originalStore.tenant_id;

    saveAbortRef.current?.abort();
    const controller = new AbortController();
    saveAbortRef.current = controller;
    const seq = ++saveSeqRef.current;

    setSaving(true);
    setError(null);
    setConflictError(null);
    setSuccessMessage(null);

    // Partial update payload: only send modified fields, never invent city/state
    const payload: Record<string, unknown> = {
      expectedUpdatedAt: originalStore.updated_at,
    };
    const settingsPatch: Record<string, unknown> = {};
    if (minValue !== (originalStore.settings?.minOrderAmount ?? 0)) settingsPatch.minOrderAmount = minValue;
    if (prepValue !== (originalStore.settings?.defaultPrepTimeMinutes ?? 30)) settingsPatch.defaultPrepTimeMinutes = prepValue;
    const previousPresentation = resolveStorefrontPresentation(originalStore.settings?.storefrontPresentation);
    if (presentation.showCover !== previousPresentation.showCover || presentation.showcaseLayout !== previousPresentation.showcaseLayout) settingsPatch.storefrontPresentation = presentation;
    if (Object.keys(settingsPatch).length) payload.settings = settingsPatch;

    if (nameChanged) {
      payload.name = trimmedName;
    }
    if (phoneChanged) {
      payload.phone = trimmedPhone;
    }
    const trimmedDoc = document.trim();
    if (trimmedDoc !== (originalStore.document || '')) {
      payload.document = trimmedDoc ? trimmedDoc : null;
    }

    if (addressTouched) {
      payload.address = anyRemainingField ? addressPatch : null;
    }

    try {
      const updated = await apiClient<StoreData>(`/stores/${targetStoreId}`, {
        method: 'PATCH',
        tenantId: targetTenantId,
        storeId: targetStoreId,
        signal: controller.signal,
        body: JSON.stringify(payload),
      });

      // Ignore late save response if the user switched store or tenant in the meantime
      if (
        controller.signal.aborted ||
        seq !== saveSeqRef.current ||
        activeStoreIdRef.current !== targetStoreId ||
        (activeTenantIdRef.current && activeTenantIdRef.current !== targetTenantId) ||
        updated.id !== targetStoreId ||
        updated.tenant_id !== targetTenantId
      ) {
        return;
      }

      hydrateForm(updated);
      setSuccessMessage('Dados da unidade atualizados com sucesso!');
      await reloadShell();
    } catch (err: any) {
      if (
        controller.signal.aborted ||
        err?.name === 'AbortError' ||
        seq !== saveSeqRef.current ||
        activeStoreIdRef.current !== targetStoreId
      ) {
        return;
      }
      if (err?.status === 409 || err?.message?.includes('outro operador') || err?.message?.includes('concorrência')) {
        setConflictError(
          'Conflito de concorrência: Os dados desta loja foram alterados por outro usuário ou sessão. Recarregue a página antes de salvar novamente.'
        );
      } else {
        setError(err instanceof Error ? err.message : 'Erro ao atualizar dados da unidade.');
      }
    } finally {
      if (!controller.signal.aborted && seq === saveSeqRef.current && activeStoreIdRef.current === targetStoreId) {
        setSaving(false);
      }
    }
  };

  if (!storeId) {
    return (
      <div className="space-y-7">
        <PageHeader
          eyebrow="Configurações"
          title="Dados da unidade"
          description="Gerencie os dados cadastrais da loja ativa."
        />
        <EmptyState
          title="Nenhuma unidade selecionada"
          description="Selecione uma loja ativa no seletor do topo para visualizar e editar suas configurações."
          icon={Store}
        />
      </div>
    );
  }

  const isStoreMatched =
    originalStore !== null &&
    originalStore.id === storeId &&
    (!tenantId || originalStore.tenant_id === tenantId);

  if (loading || (!isStoreMatched && !error)) {
    return (
      <div className="space-y-7">
        <PageHeader
          eyebrow="Configurações"
          title="Dados da unidade"
          description="Gerencie os dados cadastrais da loja ativa."
        />
        <div className="flex h-64 items-center justify-center">
          <LoadingState message="Carregando dados da unidade..." />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <div className="flex items-center gap-3">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar para configurações
        </Link>
      </div>

      <PageHeader
        eyebrow="Configurações"
        title="Dados da unidade"
        description="Atualize o nome comercial, telefone/WhatsApp de contato e endereço físico da filial selecionada."
        action={
          <Link
            href="/settings/branding"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted"
          >
            Identidade visual &amp; QR Code
          </Link>
        }
      />

      {/* Alerta de Modo Somente Leitura caso não seja Admin/Owner */}
      {!canEdit && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-800 dark:text-amber-200">
          <ShieldAlert className="h-5 w-5 shrink-0" />
          <p className="text-sm">
            <strong>Modo somente leitura:</strong> Você não possui permissão para editar os dados desta unidade. Apenas administradores e o proprietário podem realizar alterações.
          </p>
        </div>
      )}

      {/* Alerta de Conflito de Concorrência */}
      {conflictError && (
        <div className="flex flex-col gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-rose-800 dark:text-rose-200">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold">Conflito de Concorrência</p>
              <p className="mt-1">{conflictError}</p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadData(storeId)}
              className="gap-1.5 border-rose-500/40 text-rose-800 hover:bg-rose-500/20 dark:text-rose-200"
            >
              <RefreshCw className="h-4 w-4" />
              Recarregar dados mais recentes
            </Button>
          </div>
        </div>
      )}

      {/* Alerta de Erro Geral */}
      {error && (
        <div className="flex items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p className="text-sm">{error}</p>
        </div>
      )}

      {/* Alerta de Sucesso */}
      {successMessage && (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <p className="text-sm font-medium">{successMessage}</p>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Card: Dados Comerciais Básicos */}
        <Card className="border border-border/80">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <CardTitle className="text-lg">Informações Comerciais</CardTitle>
                <CardDescription>
                  Identificação da loja nos pedidos, cardápio e comunicações com clientes.
                </CardDescription>
              </div>
              <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400">
                {originalStore?.status === 'active' ? 'Unidade Ativa' : originalStore?.status || 'Status'}
              </Badge>
            </div>
          </CardHeader>

          <CardContent className="space-y-6">
            <div className="grid gap-6 md:grid-cols-2">
              <div><Label htmlFor="min-order">Pedido mínimo em reais (zero desativa)</Label><Input id="min-order" type="number" min="0" max="1000000" step="0.01" value={minOrder} onChange={(e) => setMinOrder(e.target.value)} disabled={!canEdit || saving} /></div>
              <div><Label htmlFor="prep-minutes">Tempo padrão de preparo (minutos)</Label><Input id="prep-minutes" type="number" min="1" max="1440" step="1" value={prepMinutes} onChange={(e) => setPrepMinutes(e.target.value)} disabled={!canEdit || saving} /></div>
            </div>
            <div className="grid gap-6 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="store-name" className="text-sm font-semibold">
                  Nome da Unidade / Filial <span className="text-primary">*</span>
                </Label>
                <Input
                  id="store-name"
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="Ex: Matriz Centro, Shopping Norte"
                  required
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="store-slug" className="text-sm font-semibold">
                    Identificador da Loja (Slug)
                  </Label>
                  <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Lock className="h-3 w-3" /> Imutável
                  </span>
                </div>
                <Input
                  id="store-slug"
                  type="text"
                  value={originalStore?.slug || ''}
                  readOnly
                  disabled
                  className="bg-muted/50 font-mono text-xs text-muted-foreground"
                />
              </div>
            </div>

            <div className="grid gap-6 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="store-phone" className="text-sm font-semibold">
                  Telefone / WhatsApp Comercial <span className="text-primary">*</span>
                </Label>
                <div className="relative">
                  <Input
                    id="store-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      setSuccessMessage(null);
                    }}
                    disabled={!canEdit || saving}
                    placeholder="(11) 99999-9999"
                    required
                  />
                </div>
                {formattedPhone !== phone && formattedPhone && (
                  <p className="text-[11px] text-muted-foreground">
                    Formatação: <span className="font-mono">{formattedPhone}</span>
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="store-doc" className="text-sm font-semibold">
                  CNPJ ou CPF da Filial
                </Label>
                <Input
                  id="store-doc"
                  type="text"
                  value={document}
                  onChange={(e) => {
                    setDocument(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="00.000.000/0002-00 (opcional se matriz faturar)"
                />
                {formattedDocument !== document && formattedDocument && (
                  <p className="text-[11px] text-muted-foreground">
                    Formatação sugerida: <span className="font-mono">{formattedDocument}</span>
                  </p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border border-border/80">
          <CardHeader>
            <CardTitle className="text-lg">Apresentação do cardápio</CardTitle>
            <CardDescription>Personalize a exibição das vitrines e da capa nesta unidade.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-center gap-3 text-sm font-medium">
              <input type="checkbox" className="h-4 w-4 accent-primary" checked={presentation.showCover} disabled={!canEdit || saving}
                onChange={(e) => setPresentation(prev => ({ ...prev, showCover: e.target.checked }))} />
              Mostrar capa quando houver imagem cadastrada
            </label>
            <div className="space-y-2">
              <Label htmlFor="storefront-showcase-layout">Layout das vitrines</Label>
              <select id="storefront-showcase-layout" className="w-full rounded-md border bg-background px-3 py-2 text-sm" disabled={!canEdit || saving}
                value={presentation.showcaseLayout} onChange={(e) => setPresentation(prev => ({ ...prev, showcaseLayout: e.target.value as StorefrontShowcaseLayout }))}>
                <option value="auto">Automático — carrossel mobile e grade desktop</option>
                <option value="carousel">Carrossel horizontal</option>
                <option value="grid">Grade responsiva</option>
                <option value="list">Lista compacta</option>
              </select>
            </div>
          </CardContent>
        </Card>

        {/* Card: Endereço Físico Estruturado */}
        <Card className="border border-border/80">
          <CardHeader>
            <div className="flex items-center gap-2">
              <MapPin className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <CardTitle className="text-lg">Endereço da Unidade</CardTitle>
                <CardDescription>
                  Localização física utilizada no cálculo de raio de entrega e retirada no balcão.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-6">
            <div className="grid gap-6 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="addr-cep" className="text-sm font-semibold">
                  CEP
                </Label>
                <Input
                  id="addr-cep"
                  type="text"
                  value={zipCode}
                  onChange={(e) => {
                    setZipCode(formatCEP(e.target.value));
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="00000-000"
                  maxLength={9}
                />
              </div>

              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="addr-street" className="text-sm font-semibold">
                  Logradouro (Rua / Avenida)
                </Label>
                <Input
                  id="addr-street"
                  type="text"
                  value={street}
                  onChange={(e) => {
                    setStreet(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="Ex: Rua das Flores"
                />
              </div>
            </div>

            <div className="grid gap-6 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="addr-number" className="text-sm font-semibold">
                  Número
                </Label>
                <Input
                  id="addr-number"
                  type="text"
                  value={number}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="123 ou S/N"
                />
              </div>

              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="addr-complement" className="text-sm font-semibold">
                  Complemento
                </Label>
                <Input
                  id="addr-complement"
                  type="text"
                  value={complement}
                  onChange={(e) => {
                    setComplement(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="Sala 12, Bloco B (opcional)"
                />
              </div>
            </div>

            <div className="grid gap-6 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="addr-neighborhood" className="text-sm font-semibold">
                  Bairro
                </Label>
                <Input
                  id="addr-neighborhood"
                  type="text"
                  value={neighborhood}
                  onChange={(e) => {
                    setNeighborhood(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="Centro"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="addr-city" className="text-sm font-semibold">
                  Cidade
                </Label>
                <Input
                  id="addr-city"
                  type="text"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="São Paulo"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="addr-state" className="text-sm font-semibold">
                  Estado (UF)
                </Label>
                <select
                  id="addr-state"
                  value={state}
                  onChange={(e) => {
                    setState(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  className="flex h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <option value="">Selecione (opcional)</option>
                  {BRAZILIAN_STATES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Metadados */}
            <div className="rounded-xl border border-border/60 bg-muted/20 p-4 text-xs text-muted-foreground">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  <span>
                    Unidade criada em:{' '}
                    <strong className="text-foreground">
                      {originalStore?.created_at
                        ? new Date(originalStore.created_at).toLocaleString('pt-BR')
                        : '—'}
                    </strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <RefreshCw className="h-4 w-4 text-muted-foreground" />
                  <span>
                    Última sincronização:{' '}
                    <strong className="text-foreground">
                      {originalStore?.updated_at
                        ? new Date(originalStore.updated_at).toLocaleString('pt-BR')
                        : '—'}
                    </strong>
                  </span>
                </div>
              </div>
            </div>
          </CardContent>

          {canEdit && (
            <CardFooter className="flex items-center justify-between border-t border-border/60 bg-muted/10 p-6">
              <span className="text-xs text-muted-foreground">
                {isDirty ? (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    ● Modificações não salvas
                  </span>
                ) : (
                  'Todas as alterações estão salvas'
                )}
              </span>
              <Button
                type="submit"
                disabled={!isDirty || saving}
                className="gap-2"
              >
                {saving ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Salvando...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" />
                    Salvar alterações
                  </>
                )}
              </Button>
            </CardFooter>
          )}
        </Card>
      </form>
    </div>
  );
}
