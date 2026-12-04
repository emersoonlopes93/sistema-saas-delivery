'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Check, ChevronRight, Eye, Globe, ListOrdered, Save, ShoppingBag, Store, Utensils } from 'lucide-react';
import { Button } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { SectionBasics, type CategoryOption } from './section-basics';
import { SectionVariants, type VariantItem } from './section-variants';
import { SectionModifiers, type ModifierGroupSummary } from './section-modifiers';
import { SectionAvailability, type StoreVariantAvailability } from './section-availability';
import { SectionReview, type ReadinessCheckItem } from './section-review';
import { CommercialPreview } from './commercial-preview';
import { useProductDraft } from './use-product-draft';

export type StepId = 'basics' | 'variants' | 'modifiers' | 'availability' | 'review';

export interface ProductEditorProps {
  tenantId: string;
  storeId: string;
  storeName: string;
  productId?: string; // undefined if new
  userId?: string;
  isAssistedEdit?: boolean;
  embeddedInModal?: boolean;
  onRequestClose?: () => void;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function ProductEditor({
  tenantId,
  storeId,
  storeName,
  productId: initialProductId,
  userId,
  isAssistedEdit = false,
  embeddedInModal = false,
  onRequestClose,
  onSaved,
  onDirtyChange,
  onBusyChange,
}: ProductEditorProps) {
  const router = useRouter();
  const [currentProductId, setCurrentProductId] = React.useState<string | undefined>(
    initialProductId && initialProductId !== 'new' ? initialProductId : undefined
  );

  const [activeStep, setActiveStep] = React.useState<StepId>('basics');
  const [mobileTab, setMobileTab] = React.useState<'form' | 'preview'>('form');

  // Product aggregate state
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [internalCode, setInternalCode] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [status, setStatus] = React.useState<'draft' | 'active' | 'inactive' | 'archived'>('draft');
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);

  // Entities
  const [categories, setCategories] = React.useState<CategoryOption[]>([]);
  const [variants, setVariants] = React.useState<VariantItem[]>([]);
  const [variantPriceDirty, setVariantPriceDirty] = React.useState(false);
  const [associatedGroups, setAssociatedGroups] = React.useState<ModifierGroupSummary[]>([]);
  const [allTenantGroups, setAllTenantGroups] = React.useState<ModifierGroupSummary[]>([]);
  const [availability, setAvailability] = React.useState<Record<string, StoreVariantAvailability>>({});

  // Loading & notification states
  const [loading, setLoading] = React.useState(true);
  const [savingDraft, setSavingDraft] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const [globalError, setGlobalError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  React.useEffect(() => {
    onBusyChange?.(savingDraft || publishing);
  }, [savingDraft, publishing, onBusyChange]);

  // Local draft autosave hook
  const {
    isDirty,
    hasCrossTabConflict,
    getSavedDraft,
    scheduleLocalBackup,
    markServerSynced,
    markServerSaving,
    markServerFailed,
  } = useProductDraft(tenantId, storeId, currentProductId || 'new', userId);

  const clientDraftIdRef = React.useRef<string>(
    initialProductId && initialProductId !== 'new'
      ? initialProductId
      : typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : ''
  );
  const lastUpdatedAtRef = React.useRef<string | null>(null);
  const [productUpdatedAt, setProductUpdatedAt] = React.useState<string | null>(null);
  const syncUpdatedAt = React.useCallback((ts?: string | null) => {
    if (ts) {
      lastUpdatedAtRef.current = ts;
      setProductUpdatedAt(ts);
    }
  }, []);

  const [serverReadiness, setServerReadiness] = React.useState<ReadinessCheckItem[] | null>(null);
  const [serverIsPublishable, setServerIsPublishable] = React.useState<boolean>(false);

  React.useEffect(() => {
    onDirtyChange?.(isDirty || variantPriceDirty);
  }, [isDirty, variantPriceDirty, onDirtyChange]);
  React.useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (variantPriceDirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [variantPriceDirty]);

  // Load initial catalog data (categories, existing modifier groups)
  const loadInitialData = React.useCallback(async () => {
    setLoading(true);
    setGlobalError('');

    try {
      // 1. Categories
      const catRes = await apiClient<{ items: CategoryOption[] }>('/catalog/categories?limit=100');
      setCategories(catRes.items || []);

      // 2. All modifier groups for tenant
      const groupsRes = await apiClient<{ items: ModifierGroupSummary[] }>('/catalog/modifier-groups?limit=100');
      setAllTenantGroups(groupsRes.items || []);

      // 3. If editing existing product, load product details, variants, groups, availability & image
      if (currentProductId) {
        const prod = await apiClient<{
          id: string;
          name: string;
          description?: string;
          internal_code?: string;
          category_id: string;
          status: 'draft' | 'active' | 'inactive' | 'archived';
          updated_at?: string;
        }>(`/catalog/products/${currentProductId}`);

        setName(prod.name);
        setDescription(prod.description || '');
        setInternalCode(prod.internal_code || '');
        setCategoryId(prod.category_id);
        setStatus(prod.status);
        syncUpdatedAt(prod.updated_at);

        // Image
        try {
          const img = await apiClient<{ url: string | null }>(`/catalog/products/${currentProductId}/image`);
          setImageUrl(img.url);
        } catch {
          // ignore image fetch error
        }

        // Variants
        const vars = await apiClient<{
          items: {
            id: string;
            name: string;
            sku?: string | null;
            price_cents: number;
            active: boolean;
            position: number;
            updated_at?: string;
            availability?: { available: boolean; price_override_cents: number | null } | null;
          }[];
        }>(`/catalog/products/${currentProductId}/variants?limit=100`);

        const mappedVariants: VariantItem[] = (vars.items || []).map(v => ({
          id: v.id,
          name: v.name,
          sku: v.sku,
          priceCents: v.price_cents,
          active: v.active,
          position: v.position,
          updatedAt: v.updated_at,
        }));
        setVariants(mappedVariants);

        // Store availability mapping
        const availMap: Record<string, StoreVariantAvailability> = {};
        for (const v of vars.items || []) {
          availMap[v.id] = {
            variantId: v.id,
            available: v.availability?.available ?? true,
            priceOverrideCents: v.availability?.price_override_cents ?? null,
          };
        }
        setAvailability(availMap);

        // Associated groups
        const prodGroups = await apiClient<{ items: { group_id: string; name: string }[] }>(
          `/catalog/products/${currentProductId}/modifier-groups`
        );
        const mappedGroups: ModifierGroupSummary[] = (prodGroups.items || []).map(pg => {
          const full = (groupsRes.items || []).find(g => g.id === pg.group_id);
          return (
            full || {
              id: pg.group_id,
              name: pg.name,
              min_quantity: 0,
              max_quantity: 1,
              free_quantity: 0,
              max_per_option: 1,
              active: true,
            }
          );
        });
        setAssociatedGroups(mappedGroups);
      } else {
        // If new, check for local storage draft restoration
        const local = getSavedDraft();
        if (local) {
          setName(local.name || '');
          setDescription(local.description || '');
          setInternalCode(local.internalCode || '');
          if (local.categoryId) setCategoryId(local.categoryId);
          if (local.clientDraftId) clientDraftIdRef.current = local.clientDraftId;
        }
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Falha ao carregar dados do produto');
    } finally {
      setLoading(false);
    }
  }, [currentProductId, getSavedDraft]);

  React.useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  // Track dirty changes to trigger autosave without stale closures
  const scheduleDraftBackup = React.useCallback(
    (overrides?: Partial<{ name: string; description: string; categoryId: string; internalCode: string }>) => {
      scheduleLocalBackup({
        name: overrides?.name !== undefined ? overrides.name : name,
        description: overrides?.description !== undefined ? overrides.description : description,
        categoryId: overrides?.categoryId !== undefined ? overrides.categoryId : categoryId,
        internalCode: overrides?.internalCode !== undefined ? overrides.internalCode : internalCode,
        clientDraftId: clientDraftIdRef.current,
      });
    },
    [name, description, categoryId, internalCode, scheduleLocalBackup]
  );

  // Authoritative server readiness fetcher
  const fetchServerReadiness = React.useCallback(async (pid: string) => {
    try {
      const res = await apiClient<{ isPublishable: boolean; checks: ReadinessCheckItem[] }>(
        `/catalog/products/${pid}/readiness`
      );
      setServerReadiness(res.checks);
      setServerIsPublishable(res.isPublishable);
    } catch {
      setServerReadiness(null);
    }
  }, []);

  React.useEffect(() => {
    if (activeStep === 'review' && currentProductId && !isDirty) {
      void fetchServerReadiness(currentProductId);
    }
  }, [activeStep, currentProductId, isDirty, fetchServerReadiness]);

  // Ensure product is created in DB before navigating past Basics
  async function ensureProductPersisted(): Promise<string | null> {
    if (currentProductId) return currentProductId;

    if (!name.trim()) {
      setGlobalError('Informe o nome do produto na etapa Básicos antes de prosseguir.');
      setActiveStep('basics');
      return null;
    }

    if (!categoryId) {
      setGlobalError('Selecione uma categoria na etapa Básicos antes de prosseguir.');
      setActiveStep('basics');
      return null;
    }

    setSavingDraft(true);
    markServerSaving();
    setGlobalError('');

    try {
      const created = await apiClient<{ id: string; updated_at?: string }>('/catalog/products', {
        method: 'POST',
        body: JSON.stringify({
          id: clientDraftIdRef.current || undefined,
          name: name.trim(),
          category_id: categoryId,
          description: description.trim() || null,
          internal_code: internalCode.trim() || null,
          status: status === 'active' ? 'active' : 'draft',
          position: 0,
        }),
      });

      setCurrentProductId(created.id);
      syncUpdatedAt(created.updated_at);

      // If user had local variants, persist them now
      if (variants.length > 0) {
        for (const v of variants) {
          if (v.isNew || v.id.startsWith('temp-')) {
            const added = await apiClient<{ id: string }>(`/catalog/products/${created.id}/variants`, {
              method: 'POST',
              body: JSON.stringify({
                name: v.name,
                sku: v.sku || null,
                price_cents: v.priceCents,
                active: v.active,
                position: v.position,
              }),
            });
            v.id = added.id;
            delete v.isNew;
          }
        }
      }

      // If user had associated groups locally, persist them
      if (associatedGroups.length > 0) {
        for (const g of associatedGroups) {
          await apiClient(`/catalog/products/${created.id}/modifier-groups/${g.id}`, {
            method: 'POST',
          });
        }
      }

      markServerSynced();
      setNotice('Rascunho criado e salvo no servidor.');
      return created.id;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao iniciar rascunho do produto';
      markServerFailed(msg);
      setGlobalError(msg);
      return null;
    } finally {
      setSavingDraft(false);
    }
  }

  // Step navigation
  async function handleGoToStep(targetStep: StepId) {
    if (variantPriceDirty && targetStep !== 'variants') { setGlobalError('Salve o preço ou confirme o modo de venda antes de continuar.'); return; }
    if (targetStep !== 'basics' && !currentProductId) {
      const id = await ensureProductPersisted();
      if (!id) return;
    }
    setActiveStep(targetStep);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Explicit Save Draft action
  async function handleSaveDraft() {
    if (variantPriceDirty) { setGlobalError('Salve o preço ou confirme o modo de venda antes de continuar.'); setActiveStep('variants'); return; }
    if (!name.trim()) {
      setGlobalError('Informe o nome do produto para salvar o rascunho.');
      setActiveStep('basics');
      return;
    }

    if (!categoryId) {
      setGlobalError('Selecione uma categoria para salvar o rascunho.');
      setActiveStep('basics');
      return;
    }

    setSavingDraft(true);
    markServerSaving();
    setGlobalError('');

    try {
      let savedId = currentProductId;
      if (!savedId) {
        savedId = (await ensureProductPersisted()) ?? undefined;
        if (!savedId) return;
      } else {
        const updated = await apiClient<{ id: string; updated_at?: string }>(`/catalog/products/${savedId}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: name.trim(),
            category_id: categoryId,
            description: description.trim() || null,
            internal_code: internalCode.trim() || null,
            status: status === 'active' ? 'active' : 'draft',
            position: 0,
            expectedUpdatedAt: lastUpdatedAtRef.current ?? undefined,
          }),
        });
        syncUpdatedAt(updated.updated_at);
      }

      markServerSynced();
      setNotice('Alterações salvas com sucesso no servidor.');
      if (savedId) void fetchServerReadiness(savedId);
      onSaved?.();
      setTimeout(() => setNotice(''), 4000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao salvar rascunho';
      markServerFailed(msg);
      setGlobalError(msg);
    } finally {
      setSavingDraft(false);
    }
  }

  // Atomic Publication action
  async function handlePublish() {
    if (variantPriceDirty) { setGlobalError('Salve o preço ou confirme o modo de venda antes de publicar.'); setActiveStep('variants'); return; }
    let pid = currentProductId;
    if (!pid) {
      pid = (await ensureProductPersisted()) ?? undefined;
      if (!pid) return;
    }

    setPublishing(true);
    markServerSaving();
    setGlobalError('');

    try {
      // 1. Save latest basics with expectedUpdatedAt check
      const saved = await apiClient<{ id: string; updated_at?: string }>(`/catalog/products/${pid}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: name.trim(),
          category_id: categoryId,
          description: description.trim() || null,
          internal_code: internalCode.trim() || null,
          status: status, // Preserves active or draft status
          position: 0,
          expectedUpdatedAt: lastUpdatedAtRef.current ?? undefined,
        }),
      });
      syncUpdatedAt(saved.updated_at);

      // 2. Call backend atomic publish endpoint with expectedUpdatedAt
      await apiClient<{ status: string; message: string; updated_at?: string }>(
        `/catalog/products/${pid}/publish`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedUpdatedAt: lastUpdatedAtRef.current ?? undefined,
          }),
        }
      );

      setStatus('active');
      markServerSynced();
      setNotice('Produto publicado com sucesso no cardápio!');
      onSaved?.();
      if (embeddedInModal) {
        setTimeout(() => {
          onRequestClose?.();
        }, 500);
      } else {
        setTimeout(() => {
          router.push('/catalog/products');
        }, 1500);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Falha ao publicar produto');
    } finally {
      setPublishing(false);
    }
  }

  // Compute live readiness checklist
  const selectedCategory = categories.find(c => c.id === categoryId);
  const activeVariants = variants.filter(v => v.active);

  const checks: ReadinessCheckItem[] = React.useMemo(() => {
    const list: ReadinessCheckItem[] = [];

    // Basics: Category
    if (!categoryId) {
      list.push({
        id: 'category',
        label: 'Categoria obrigatória',
        section: 'basics',
        status: 'error',
        message: 'Selecione uma categoria do cardápio.',
      });
    } else if (selectedCategory && !selectedCategory.active) {
      list.push({
        id: 'category',
        label: 'Categoria inativa',
        section: 'basics',
        status: 'error',
        message: `A categoria "${selectedCategory.name}" está inativa no sistema.`,
      });
    } else {
      list.push({
        id: 'category',
        label: 'Categoria vinculada',
        section: 'basics',
        status: 'ok',
        message: `Vinculado à categoria "${selectedCategory?.name || 'Válida'}".`,
      });
    }

    // Basics: Name
    if (name.trim().length >= 2) {
      list.push({
        id: 'name',
        label: 'Nome do produto',
        section: 'basics',
        status: 'ok',
        message: 'Nome preenchido corretamente.',
      });
    } else {
      list.push({
        id: 'name',
        label: 'Nome do produto',
        section: 'basics',
        status: 'error',
        message: 'O nome precisa ter pelo menos 2 caracteres.',
      });
    }

    // Basics: Image
    if (imageUrl) {
      list.push({
        id: 'image',
        label: 'Foto do produto',
        section: 'basics',
        status: 'ok',
        message: 'Foto de apresentação cadastrada.',
      });
    } else {
      list.push({
        id: 'image',
        label: 'Foto do produto',
        section: 'basics',
        status: 'warning',
        message: 'Adicione uma foto para aumentar as vendas no cardápio.',
      });
    }

    // Variants
    if (activeVariants.length > 0) {
      const allPricesValid = activeVariants.every(v => v.priceCents >= 0);
      if (allPricesValid) {
        list.push({
          id: 'variants',
          label: 'Opções e preços',
          section: 'variants',
          status: 'ok',
          message: `${activeVariants.length} tamanho(s) ativo(s) com preço definido.`,
        });
      } else {
        list.push({
          id: 'variants',
          label: 'Preço indefinido',
          section: 'variants',
          status: 'error',
          message: 'Existem variações ativas sem preço válido.',
        });
      }
    } else {
      list.push({
        id: 'variants',
        label: 'Tamanhos e preços',
        section: 'variants',
        status: 'error',
        message: 'Cadastre ao menos uma variação ou tamanho ativo para venda.',
      });
    }

    // Modifiers
    if (associatedGroups.length > 0) {
      list.push({
        id: 'modifiers',
        label: 'Complementos e opcionais',
        section: 'modifiers',
        status: 'ok',
        message: `${associatedGroups.length} grupo(s) de complementos vinculado(s).`,
      });
    } else {
      list.push({
        id: 'modifiers',
        label: 'Complementos e opcionais',
        section: 'modifiers',
        status: 'ok',
        message: 'Sem complementos obrigatórios (opcional).',
      });
    }

    // Availability
    if (activeVariants.length > 0) {
      const availableVariantsCount = activeVariants.filter(
        v => availability[v.id]?.available !== false
      ).length;

      if (availableVariantsCount === 0) {
        list.push({
          id: 'availability',
          label: 'Disponibilidade na loja',
          section: 'availability',
          status: 'warning',
          message: 'Todas as variações estão desativadas para a loja ativa.',
        });
      } else {
        list.push({
          id: 'availability',
          label: 'Disponibilidade na loja',
          section: 'availability',
          status: 'ok',
          message: `${availableVariantsCount} tamanho(s) disponível(is) na loja atual.`,
        });
      }
    }

    return list;
  }, [name, categoryId, selectedCategory, imageUrl, activeVariants, associatedGroups, availability]);

  const localIsPublishable = checks.every(c => c.status !== 'error');
  const effectiveChecks = !isDirty && serverReadiness ? serverReadiness : checks;
  const effectiveIsPublishable = !isDirty && serverReadiness ? serverIsPublishable : localIsPublishable;

  const steps: { id: StepId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'basics', label: 'Básicos', icon: Utensils },
    { id: 'variants', label: 'Preço e opções', icon: ListOrdered },
    { id: 'modifiers', label: 'Complementos', icon: ShoppingBag },
    { id: 'availability', label: 'Disponibilidade', icon: Store },
    { id: 'review', label: 'Revisão & Publicar', icon: Globe },
  ];

  const currentStepIndex = steps.findIndex(s => s.id === activeStep);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
        Carregando editor de produto...
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-20 lg:pb-8">
      {/* Top Bar with Back Link, Title, Status & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          {embeddedInModal ? (
            <button
              type="button"
              onClick={() => onRequestClose?.()}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              aria-label="Fechar editor de produto"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : (
            <Link
              href="/catalog/products"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              aria-label="Voltar para a lista de produtos"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
          )}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                {name || (currentProductId ? 'Editar Produto' : 'Novo Produto')}
              </h1>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  status === 'active'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {status === 'active' ? 'Ativo' : 'Rascunho'}
              </span>
              {hasCrossTabConflict && (
                <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                  Modificado em outra aba
                </span>
              )}
              {isDirty ? (
                <span className="hidden sm:inline-block rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  Alterações não salvas
                </span>
              ) : (
                <span className="hidden sm:inline-block rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  Sincronizado
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Loja ativa: <strong className="text-foreground">{storeName}</strong>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleSaveDraft}
            disabled={savingDraft || publishing}
            className="gap-1.5"
          >
            <Save className="h-4 w-4" />
            <span className="hidden sm:inline">Salvar rascunho</span>
          </Button>

          {!isAssistedEdit && (
            <Button
              type="button"
              size="sm"
              onClick={handlePublish}
              disabled={!effectiveIsPublishable || isDirty || variantPriceDirty || publishing || savingDraft}
              className="gap-1.5"
            >
              <Globe className="h-4 w-4" />
              <span>Publicar</span>
            </Button>
          )}
        </div>
      </div>

      {/* Global Alerts */}
      {globalError && (
        <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive font-medium">
          {globalError}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm text-emerald-800 dark:text-emerald-300 font-medium">
          {notice}
        </p>
      )}

      {/* Mobile Mode Switcher (Formulário vs Prévia) */}
      <div className="flex lg:hidden rounded-lg border border-border p-1 bg-muted/40">
        <button
          type="button"
          onClick={() => setMobileTab('form')}
          className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
            mobileTab === 'form'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Editor ({currentStepIndex + 1}/5)
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('preview')}
          className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
            mobileTab === 'preview'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Prévia comercial
        </button>
      </div>

      {/* Stepper Navigation Tabs */}
      <nav aria-label="Etapas do cadastro" className="overflow-x-auto pb-1">
        <ol aria-label="Etapas do cadastro" className="flex items-center min-w-max gap-2 border-b border-border pb-2">
          {steps.map((s, idx) => {
            const isCurrent = s.id === activeStep;
            const isPast = idx < currentStepIndex;

            return (
              <li key={s.id} className="flex items-center">
                <button
                  type="button"
                  onClick={() => handleGoToStep(s.id)}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-all ${
                    isCurrent
                      ? 'bg-primary text-primary-foreground font-semibold shadow-sm'
                      : isPast
                      ? 'text-foreground hover:bg-muted'
                      : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${
                      isCurrent
                        ? 'bg-primary-foreground text-primary'
                        : isPast
                        ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {isPast ? <Check className="h-3 w-3" /> : idx + 1}
                  </span>
                  <span>{s.label}</span>
                </button>
                {idx < steps.length - 1 && (
                  <ChevronRight className="h-4 w-4 text-muted-foreground/40 mx-1 shrink-0" />
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Main Grid: Left Form (2 Cols) | Right Preview (1 Col) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
        {/* Left Column: Form Section Content */}
        <div className={`lg:col-span-2 ${mobileTab === 'preview' ? 'hidden lg:block' : 'block'}`}>
          <div className="rounded-2xl border border-border bg-card p-5 sm:p-7 shadow-sm">
            {activeStep === 'basics' && (
              <SectionBasics
                productId={currentProductId}
                name={name}
                onNameChange={val => {
                  setName(val);
                  scheduleDraftBackup({ name: val });
                }}
                description={description}
                onDescriptionChange={val => {
                  setDescription(val);
                  scheduleDraftBackup({ description: val });
                }}
                internalCode={internalCode}
                onInternalCodeChange={val => {
                  setInternalCode(val);
                  scheduleDraftBackup({ internalCode: val });
                }}
                categoryId={categoryId}
                onCategoryChange={id => {
                  setCategoryId(id);
                  scheduleDraftBackup({ categoryId: id });
                }}
                categories={categories}
                onCategoryCreated={cat => {
                  setCategories(prev => [...prev, { id: cat.id, name: cat.name, active: true }]);
                  setCategoryId(cat.id);
                  scheduleDraftBackup({ categoryId: cat.id });
                }}
                imageUrl={imageUrl}
                expectedUpdatedAt={productUpdatedAt ?? lastUpdatedAtRef.current ?? undefined}
                onImageUploaded={(url, newUpdatedAt) => {
                  setImageUrl(url);
                  syncUpdatedAt(newUpdatedAt);
                }}
                onImageRemoved={newUpdatedAt => {
                  setImageUrl(null);
                  syncUpdatedAt(newUpdatedAt);
                }}
              />
            )}

            {activeStep === 'variants' && (
              <SectionVariants
                productId={currentProductId}
                variants={variants}
                onProductSaved={ts => { setVariantPriceDirty(false); syncUpdatedAt(ts); void loadInitialData(); void fetchServerReadiness(currentProductId!); }}
                onBusyChange={setSavingDraft}
                onDirtyChange={setVariantPriceDirty}
                isAssistedEdit={isAssistedEdit}
                onVariantsChange={newVariants => {
                  setVariants(newVariants);
                }}
              />
            )}

            {activeStep === 'modifiers' && (
              <SectionModifiers
                productId={currentProductId}
                associatedGroups={associatedGroups}
                allTenantGroups={allTenantGroups}
                onAssociatedChange={newGroups => {
                  setAssociatedGroups(newGroups);
                }}
                onGroupCreated={group => {
                  setAllTenantGroups(prev => [...prev, group]);
                }}
              />
            )}

            {activeStep === 'availability' && (
              <SectionAvailability
                productId={currentProductId}
                storeName={storeName}
                variants={variants}
                availability={availability}
                onAvailabilityChange={newAvail => {
                  setAvailability(newAvail);
                }}
              />
            )}

            {activeStep === 'review' && (
              <SectionReview
                checks={effectiveChecks}
                isPublishable={effectiveIsPublishable}
                status={status}
                onSaveDraft={handleSaveDraft}
                onPublish={handlePublish}
                savingDraft={savingDraft}
                publishing={publishing}
                isDirty={isDirty}
                isServerAuthoritative={!isDirty && !!serverReadiness}
              />
            )}

            {/* Stepper Navigation Footer Buttons */}
            <div className="mt-8 flex items-center justify-between border-t border-border pt-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  const prevStep = steps[currentStepIndex - 1];
                  if (prevStep) {
                    handleGoToStep(prevStep.id);
                  }
                }}
                disabled={currentStepIndex === 0}
              >
                Voltar
              </Button>

              <div className="flex items-center gap-2">
                {currentStepIndex < steps.length - 1 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      const nextStep = steps[currentStepIndex + 1];
                      if (nextStep) {
                        handleGoToStep(nextStep.id);
                      }
                    }}
                    className="gap-1.5"
                  >
                    <span>Próxima etapa</span>
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                ) : !isAssistedEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={handlePublish}
                    disabled={!effectiveIsPublishable || isDirty || publishing || savingDraft}
                    className="gap-1.5"
                  >
                    <Globe className="h-4 w-4" />
                    <span>Publicar produto</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Sticky Commercial Preview */}
        <div
          className={`lg:col-span-1 lg:sticky lg:top-6 space-y-4 ${
            mobileTab === 'form' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
            <span>Apresentação Comercial</span>
            <span className="flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
              <Eye className="h-3.5 w-3.5" /> Visão do cliente
            </span>
          </div>

          <CommercialPreview
            name={name}
            description={description}
            categoryName={selectedCategory?.name}
            imageUrl={imageUrl}
            variants={variants.map(v => ({
              id: v.id,
              name: v.name,
              priceCents: v.priceCents,
              active: v.active,
              availableInStore: availability[v.id]?.available,
              priceOverrideCents: availability[v.id]?.priceOverrideCents,
            }))}
            modifierGroupsCount={associatedGroups.length}
            storeName={storeName}
            status={status}
          />
        </div>
      </div>
    </div>
  );
}

