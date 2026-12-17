'use client';

import * as React from 'react';
import { PizzaConfiguratorDialog } from '@saas/ui/dist/pizza-configurator-dialog.js';
import type { PizzaConfiguration } from '@saas/ui/dist/pizza-configurator.js';
import { pizzaCompositionLines, type PizzaPublicDetail, type PizzaSnapshot } from '@saas/contracts';
import Link from 'next/link';
import {
  AlertTriangle,
  Banknote,
  Calculator,
  CheckCircle2,
  CreditCard,
  Info,
  Minus,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  UserCheck,
  UserX,
  Wallet,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  cn,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  PaymentMethod,
  PosCatalogProduct,
  PosCatalogResponse,
  PosCreateOrderResponse,
  PosCustomerCandidate,
  PosQuoteResponse,
} from '@saas/contracts';
import { formatCurrencyBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { PrintActionButton } from '@/components/printing/print-trigger-button';
import { apiClient } from '@/lib/api-client';
import { useMerchantFetch } from '@/components/merchant-query-provider';

const formatCentsBRL = (cents: number) => formatCurrencyBRL(cents / 100);

type CartItem = {
  itemKind?: 'pizza';
  pizza?: PizzaConfiguration;
  localId: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  unitPriceCents: number;
  extrasCents: number;
  quantity: number;
  notes: string;
  selections: { optionId: string; optionName: string; priceCents: number; quantity: number }[];
};

function computeLocalLineUnitTotal(
  product: PosCatalogProduct,
  variantPriceCents: number,
  selections: Record<string, number>,
): { extrasCents: number; totalCents: number; valid: boolean; error: string | null } {
  let extrasCents = 0;
  for (const group of product.modifierGroups) {
    let groupQty = 0;
    const priced: { id: string; price: number; qty: number }[] = [];
    for (const opt of group.options) {
      const qty = selections[opt.id] ?? 0;
      if (qty <= 0) continue;
      if (qty > group.maxPerOption || (opt.maxQuantity !== null && qty > opt.maxQuantity)) {
        return {
          extrasCents: 0,
          totalCents: variantPriceCents,
          valid: false,
          error: `Quantidade inválida em "${opt.name}"`,
        };
      }
      groupQty += qty;
      priced.push({ id: opt.id, price: opt.priceCents, qty });
    }
    if (groupQty < group.minQuantity) {
      return {
        extrasCents: 0,
        totalCents: variantPriceCents,
        valid: false,
        error: `Selecione ao menos ${group.minQuantity} opção(ões) em "${group.name}"`,
      };
    }
    if (groupQty > group.maxQuantity) {
      return {
        extrasCents: 0,
        totalCents: variantPriceCents,
        valid: false,
        error: `Limite máximo de ${group.maxQuantity} em "${group.name}"`,
      };
    }
    priced.sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
    let free = group.freeQuantity;
    for (const item of priced) {
      const freeUnits = Math.min(free, item.qty);
      free -= freeUnits;
      extrasCents += (item.qty - freeUnits) * item.price;
    }
  }
  return {
    extrasCents,
    totalCents: variantPriceCents + extrasCents,
    valid: true,
    error: null,
  };
}

function parseBrlToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

export default function PosPage() {
  const {
    tenantId,
    storeId,
    posEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const canAccessPos = can(Permissions.POS_ACCESS);
  const canCreateOrder = can(Permissions.POS_CREATE_ORDER);

  const [catalogSnapshot, setCatalogSnapshot] = React.useState<{ scope: string; data: PosCatalogResponse } | null>(null);
  const catalogScope = `${tenantId}:${storeId}`;
  const catalogData = catalogSnapshot?.scope === catalogScope ? catalogSnapshot.data : null;
  const catalogSequence = React.useRef(0);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  // Filters
  const [searchTerm, setSearchTerm] = React.useState('');
  const [selectedCategoryId, setSelectedCategoryId] = React.useState<string>('all');

  // Product configurator modal
  const [configuringProduct, setConfiguringProduct] = React.useState<PosCatalogProduct | null>(null);
  const [modalVariantId, setModalVariantId] = React.useState<string>('');
  const [modalSelections, setModalSelections] = React.useState<Record<string, number>>({});
  const [modalQty, setModalQty] = React.useState<number>(1);
  const [modalNotes, setModalNotes] = React.useState<string>('');

  // Cart & Server Quote
  const [cart, setCart] = React.useState<CartItem[]>([]);
  const [mobileCartOpen, setMobileCartOpen] = React.useState(false);
  const mobileCartDialogRef = React.useRef<HTMLDialogElement>(null);
  const mobileCartTriggerRef = React.useRef<HTMLButtonElement>(null);
  const wasMobileCartOpenRef = React.useRef(false);

  React.useEffect(() => {
    const dialog = mobileCartDialogRef.current;
    if (!dialog) return;
    if (mobileCartOpen) {
      if (!dialog.open) dialog.showModal();
      wasMobileCartOpenRef.current = true;
    } else {
      if (dialog.open) dialog.close();
      if (wasMobileCartOpenRef.current) {
        wasMobileCartOpenRef.current = false;
        mobileCartTriggerRef.current?.focus();
      }
    }
  }, [mobileCartOpen]);
  const [pizzaEditor,setPizzaEditor]=React.useState<{detail:PizzaPublicDetail;line?:CartItem;scope:string}|null>(null);
  const activePizza=pizzaEditor?.scope===catalogScope?pizzaEditor:null;
  const quotePizza=React.useCallback(async(selection:PizzaConfiguration):Promise<PizzaSnapshot & {compositionHash:string}>=>{
    if(!activePizza)throw new Error('Selecione uma pizza.');
    return apiClient(`/pos/pizzas/${activePizza.detail.id}/quote`,{tenantId,storeId,method:'POST',body:JSON.stringify(selection)});
  },[activePizza,tenantId,storeId]);
  async function openPizza(id:string,line?:CartItem) {
    setMobileCartOpen(false);
    try{const detail=await apiClient<PizzaPublicDetail>(`/pos/pizzas/${id}`,{tenantId,storeId});setPizzaEditor({detail,line,scope:catalogScope});}
    catch(err){setError(err instanceof Error?err.message:'Pizza indisponível.');}
  }
  const [serverQuote, setServerQuote] = React.useState<PosQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = React.useState(false);
  const [quoteError, setQuoteError] = React.useState('');

  // Customer (optional)
  const [selectedCustomer, setSelectedCustomer] = React.useState<PosCustomerCandidate | null>(null);
  const [couponInput, setCouponInput] = React.useState('');
  const [appliedCouponCode, setAppliedCouponCode] = React.useState<string | null>(null);
  const [customerLoyalty, setCustomerLoyalty] = React.useState<{
    enabled: boolean;
    cashbackBalanceCents: number;
    pointsBalance: number;
  } | null>(null);
  const [posRewards, setPosRewards] = React.useState<
    Array<{ id: string; name: string; pointsCost: number; discountCents: number }>
  >([]);
  const [cashbackInput, setCashbackInput] = React.useState('');
  const [appliedCashbackCents, setAppliedCashbackCents] = React.useState(0);
  const [selectedRewardId, setSelectedRewardId] = React.useState<string | null>(null);
  const [walkInName, setWalkInName] = React.useState('');
  const [customerSearchTerm, setCustomerSearchTerm] = React.useState('');
  const [customerResults, setCustomerResults] = React.useState<PosCustomerCandidate[]>([]);
  const [customerSearching, setCustomerSearching] = React.useState(false);

  // Payment & Notes
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>('cash');
  const [confirmPayment, setConfirmPayment] = React.useState<boolean>(true);
  const [changeForInput, setChangeForInput] = React.useState<string>('');
  const [proofReference, setProofReference] = React.useState<string>('');
  const [orderNotes, setOrderNotes] = React.useState<string>('');

  // Submission & Idempotency per sale intention
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState('');
  const [lastOrder, setLastOrder] = React.useState<PosCreateOrderResponse | null>(null);
  const saleIdempotencyKeyRef = React.useRef<string>('');
  const salePayloadSignatureRef = React.useRef<string>('');

  const fetchQuery = useMerchantFetch();
  const loadCatalog = React.useCallback(async () => {
    const seq = ++catalogSequence.current;
    if (!tenantId || !storeId || !posEnabled || !canAccessPos) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const data = await fetchQuery<PosCatalogResponse>('/pos/catalog', {
        tenantId,
        storeId,
      });
      if (seq !== catalogSequence.current) return;
      setCatalogSnapshot({ scope: `${tenantId}:${storeId}`, data });

      // Default payment method to first enabled method
      if (data.storeOrderSettings.cashEnabled) {
        setPaymentMethod('cash');
        setConfirmPayment(Boolean(data.openCashSession));
      } else if (data.storeOrderSettings.pixEnabled) {
        setPaymentMethod('pix');
        setConfirmPayment(false);
      } else if (data.storeOrderSettings.cardEnabled) {
        setPaymentMethod('card');
        setConfirmPayment(false);
      }
    } catch (err) {
      if (seq !== catalogSequence.current || (err as { name?: string }).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Não foi possível carregar o PDV.');
    } finally {
      if (seq === catalogSequence.current) setLoading(false);
    }
  }, [tenantId, storeId, posEnabled, canAccessPos, fetchQuery]);

  React.useEffect(() => {
    if (!shellLoading) {
      void loadCatalog();
    }
  }, [shellLoading, loadCatalog]);

  // Reset cart & sale state when store switches
  React.useEffect(() => {
    setCart([]);
    setPizzaEditor(null);
    setServerQuote(null);
    setSelectedCustomer(null);
    setWalkInName('');
    setOrderNotes('');
    setChangeForInput('');
    setProofReference('');
    setLastOrder(null);
    setSubmitError('');
    setCouponInput('');
    setAppliedCouponCode(null);
    setCustomerLoyalty(null);
    setCashbackInput('');
    setAppliedCashbackCents(0);
    setSelectedRewardId(null);
    setMobileCartOpen(false);
    saleIdempotencyKeyRef.current = '';
    salePayloadSignatureRef.current = '';
  }, [tenantId, storeId]);

  // Customer search with debounce
  React.useEffect(() => {
    if (!tenantId || !storeId || !posEnabled || !canAccessPos) return;
    const trimmed = customerSearchTerm.trim();
    if (trimmed.length < 2) {
      setCustomerResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setCustomerSearching(true);
      try {
        const res = await apiClient<{ items: PosCustomerCandidate[] }>(
          `/pos/customers?q=${encodeURIComponent(trimmed)}&limit=8`,
          { tenantId, storeId },
        );
        setCustomerResults(res.items);
      } catch {
        setCustomerResults([]);
      } finally {
        setCustomerSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [customerSearchTerm, tenantId, storeId, posEnabled, canAccessPos]);

  // Load POS rewards & selected customer loyalty balance
  React.useEffect(() => {
    if (!tenantId || !storeId || !posEnabled || !canAccessPos) return;
    apiClient<Array<{ id: string; name: string; pointsCost: number; discountCents: number }>>(
      '/pos/rewards',
      { tenantId, storeId },
    )
      .then((list) => setPosRewards(Array.isArray(list) ? list : []))
      .catch(() => setPosRewards([]));
  }, [tenantId, storeId, posEnabled, canAccessPos]);

  React.useEffect(() => {
    setCashbackInput('');
    setAppliedCashbackCents(0);
    setSelectedRewardId(null);
    if (!tenantId || !storeId || !selectedCustomer) {
      setCustomerLoyalty(null);
      return;
    }
    apiClient<{ enabled: boolean; cashbackBalanceCents: number; pointsBalance: number }>(
      `/pos/customers/${selectedCustomer.id}/loyalty`,
      { tenantId, storeId },
    )
      .then((res) => setCustomerLoyalty(res))
      .catch(() => setCustomerLoyalty(null));
  }, [selectedCustomer, tenantId, storeId]);

  // Server-authoritative cart quote sync
  React.useEffect(() => {
    if (!tenantId || !storeId || cart.length === 0) {
      setServerQuote(null);
      setQuoteError('');
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      setQuoteError('');
      try {
        const res = await apiClient<PosQuoteResponse>('/pos/quote', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            couponCode: appliedCouponCode || undefined,
            customerId: selectedCustomer?.id ?? null,
            cashbackRedeemedCents: appliedCashbackCents > 0 ? appliedCashbackCents : undefined,
            pointsRewardId: selectedRewardId || undefined,
            items: cart.map((item) => item.itemKind === 'pizza' && item.pizza ? {itemKind:'pizza',productId:item.productId,variantId:item.variantId,quantity:item.quantity,notes:item.notes||undefined,pizza:item.pizza} : ({
              productId: item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
              notes: item.notes || undefined,
              selections: item.selections.map((s) => ({
                optionId: s.optionId,
                quantity: s.quantity,
              })),
            })),
          }),
        });
        if (!cancelled) {
          setServerQuote(res);
        }
      } catch (err) {
        if (!cancelled) {
          setQuoteError(
            err instanceof Error ? err.message : 'Erro ao recalcular preços no servidor.',
          );
          if (appliedCouponCode) setAppliedCouponCode(null);
          if (appliedCashbackCents > 0) setAppliedCashbackCents(0);
          if (selectedRewardId) setSelectedRewardId(null);
        }
      } finally {
        if (!cancelled) {
          setQuoteLoading(false);
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    cart,
    tenantId,
    storeId,
    appliedCouponCode,
    selectedCustomer?.id,
    appliedCashbackCents,
    selectedRewardId,
  ]);

  // Keep confirmPayment consistent when switching payment method
  const handleSelectPaymentMethod = (method: PaymentMethod) => {
    setPaymentMethod(method);
    setSubmitError('');
    if (method === 'cash') {
      setConfirmPayment(Boolean(catalogData?.openCashSession));
      setProofReference('');
    } else {
      // Pix e cartão NÃO confirmam automaticamente sem autorização explícita do operador
      setConfirmPayment(false);
      setChangeForInput('');
    }
  };

  const openProductConfig = (product: PosCatalogProduct) => {
    if (!product.available) return;
    const availableVariants = product.variants.filter((v) => v.available);
    const firstVariant = availableVariants[0];
    if (!firstVariant) return;

    // 1-click quick add if single variant and no modifier groups
    if (availableVariants.length === 1 && product.modifierGroups.length === 0) {
      setLastOrder(null);
      setSubmitError('');
      setCart((prev) => {
        const existingIdx = prev.findIndex(
          (item) =>
            item.productId === product.id &&
            item.variantId === firstVariant.id &&
            item.selections.length === 0 &&
            !item.notes,
        );
        if (existingIdx >= 0) {
          const next = [...prev];
          const current = next[existingIdx];
          if (current && current.quantity < 50) {
            next[existingIdx] = { ...current, quantity: current.quantity + 1 };
          }
          return next;
        }
        return [
          ...prev,
          {
            localId: crypto.randomUUID(),
            productId: product.id,
            productName: product.name,
            variantId: firstVariant.id,
            variantName: firstVariant.name,
            unitPriceCents: firstVariant.priceCents,
            extrasCents: 0,
            quantity: 1,
            notes: '',
            selections: [],
          },
        ];
      });
      return;
    }

    setConfiguringProduct(product);
    setModalVariantId(firstVariant.id);
    setModalSelections({});
    setModalQty(1);
    setModalNotes('');
  };

  const handleConfirmModalItem = () => {
    if (!configuringProduct) return;
    const variant = configuringProduct.variants.find(
      (v) => v.id === modalVariantId && v.available,
    );
    if (!variant) return;

    const preview = computeLocalLineUnitTotal(
      configuringProduct,
      variant.priceCents,
      modalSelections,
    );
    if (!preview.valid) return;

    const selections = configuringProduct.modifierGroups.flatMap((g) =>
      g.options
        .filter((opt) => (modalSelections[opt.id] ?? 0) > 0)
        .map((opt) => ({
          optionId: opt.id,
          optionName: opt.name,
          priceCents: opt.priceCents,
          quantity: modalSelections[opt.id] ?? 0,
        })),
    );

    setLastOrder(null);
    setSubmitError('');
    setCart((prev) => [
      ...prev,
      {
        localId: crypto.randomUUID(),
        productId: configuringProduct.id,
        productName: configuringProduct.name,
        variantId: variant.id,
        variantName: variant.name,
        unitPriceCents: variant.priceCents,
        extrasCents: preview.extrasCents,
        quantity: modalQty,
        notes: modalNotes.trim(),
        selections,
      },
    ]);
    setConfiguringProduct(null);
  };

  const localTotalCents = cart.reduce(
    (sum, item) => sum + (item.unitPriceCents + item.extrasCents) * item.quantity,
    0,
  );
  const effectiveTotalCents = serverQuote?.totalCents ?? localTotalCents;

  const parsedChangeForCents =
    paymentMethod === 'cash' ? parseBrlToCents(changeForInput) : null;
  const computedChangeCents =
    paymentMethod === 'cash' &&
    parsedChangeForCents !== null &&
    parsedChangeForCents > effectiveTotalCents
      ? parsedChangeForCents - effectiveTotalCents
      : 0;

  const handleSubmitOrder = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || cart.length === 0 || !canCreateOrder) return;

    setSubmitError('');
    setLastOrder(null);

    if (
      paymentMethod === 'cash' &&
      confirmPayment &&
      !catalogData?.openCashSession
    ) {
      setSubmitError(
        'Não há sessão de caixa aberta nesta loja. Abra o caixa ou deixe o pagamento como pendente.',
      );
      return;
    }

    if (
      paymentMethod === 'cash' &&
      parsedChangeForCents !== null &&
      parsedChangeForCents < effectiveTotalCents
    ) {
      setSubmitError('O valor informado para troco não pode ser menor que o total do pedido.');
      return;
    }

    const payloadBody = {
      customerId: selectedCustomer?.id ?? null,
      customerName: selectedCustomer ? undefined : walkInName.trim() || undefined,
      paymentMethod,
      confirmPayment,
      changeForCents:
        paymentMethod === 'cash' && parsedChangeForCents !== null
          ? parsedChangeForCents
          : undefined,
      proofReference:
        paymentMethod !== 'cash' && confirmPayment && proofReference.trim()
          ? proofReference.trim()
          : undefined,
      notes: orderNotes.trim() || undefined,
      couponCode: appliedCouponCode || undefined,
      cashbackRedeemedCents: appliedCashbackCents > 0 ? appliedCashbackCents : undefined,
      pointsRewardId: selectedRewardId || undefined,
      expectedTotalCents: serverQuote?.totalCents ?? undefined,
      items: cart.map((item) => item.itemKind === 'pizza' && item.pizza ? {itemKind:'pizza',productId:item.productId,variantId:item.variantId,quantity:item.quantity,notes:item.notes||undefined,pizza:item.pizza} : ({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
        notes: item.notes || undefined,
        selections: item.selections.map((s) => ({
          optionId: s.optionId,
          quantity: s.quantity,
        })),
      })),
    };

    const signature = JSON.stringify(payloadBody);
    if (!saleIdempotencyKeyRef.current || salePayloadSignatureRef.current !== signature) {
      saleIdempotencyKeyRef.current = crypto.randomUUID();
      salePayloadSignatureRef.current = signature;
    }

    setSubmitting(true);
    try {
      const created = await apiClient<PosCreateOrderResponse>('/pos/orders', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          idempotencyKey: saleIdempotencyKeyRef.current,
          ...payloadBody,
        }),
      });

      setLastOrder(created);
      setCart([]);
      setServerQuote(null);
      setSelectedCustomer(null);
      setWalkInName('');
      setOrderNotes('');
      setChangeForInput('');
      setProofReference('');
      setCouponInput('');
      setAppliedCouponCode(null);
      setCashbackInput('');
      setAppliedCashbackCents(0);
      setSelectedRewardId(null);
      setMobileCartOpen(false);
      saleIdempotencyKeyRef.current = '';
      salePayloadSignatureRef.current = '';
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Erro ao registrar pedido no PDV.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (shellLoading) {
    return <LoadingState message="Carregando contexto do PDV..." />;
  }

  if (shellError) {
    return <ErrorState message={shellError} />;
  }

  if (!posEnabled) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Operação"
          title="PDV de Balcão"
          description="Ponto de venda ágil para lançamento de pedidos presenciais."
        />
        <ErrorState
          title="Módulo PDV não habilitado"
          message="O plano atual da sua empresa não inclui o módulo PDV (pos) ou sua dependência (orders)."
        />
      </div>
    );
  }

  if (!canAccessPos) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Operação"
          title="PDV de Balcão"
          description="Ponto de venda ágil para lançamento de pedidos presenciais."
        />
        <ErrorState
          title="Acesso restrito"
          message="Seu perfil de usuário não possui permissão para operar o PDV de Balcão."
        />
      </div>
    );
  }

  if (loading) {
    return <LoadingState message="Carregando catálogo e status do caixa..." />;
  }

  if (error || !catalogData) {
    return (
      <ErrorState
        message={error || 'Não foi possível inicializar o PDV.'}
        onRetry={() => void loadCatalog()}
      />
    );
  }

  const filteredProducts = catalogData.products.filter((product) => {
    const matchesCat =
      selectedCategoryId === 'all' || product.categoryId === selectedCategoryId;
    const term = searchTerm.trim().toLowerCase();
    const matchesTerm =
      !term ||
      product.name.toLowerCase().includes(term) ||
      (product.description ?? '').toLowerCase().includes(term);
    return matchesCat && matchesTerm;
  });

  const filteredPizzas = (catalogData.pizzas??[]).filter((p)=>(selectedCategoryId==='all'||p.categoryId===selectedCategoryId)&&p.name.toLowerCase().includes(searchTerm.toLowerCase()));

  const modalVariant = configuringProduct?.variants.find((v) => v.id === modalVariantId);
  const modalPreview =
    configuringProduct && modalVariant
      ? computeLocalLineUnitTotal(configuringProduct, modalVariant.priceCents, modalSelections)
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operação"
        title="PDV de Balcão"
        description="Lance pedidos presenciais com cálculo validado no servidor e integração direta ao caixa e ao KDS."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {catalogData.openCashSession ? (
              <Link href="/cash">
                <Badge variant="success" className="gap-1.5 px-3 py-1.5 text-xs">
                  <Wallet className="h-3.5 w-3.5" />
                  Caixa aberto
                </Badge>
              </Link>
            ) : (
              <Link href="/cash">
                <Badge
                  variant="default"
                  className="gap-1.5 bg-amber-500/15 px-3 py-1.5 text-xs text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Caixa fechado
                </Badge>
              </Link>
            )}
            <Button variant="outline" size="sm" onClick={() => void loadCatalog()}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Atualizar
            </Button>
          </div>
        }
      />

      {lastOrder && (
        <Card className="border-emerald-500/40 bg-emerald-500/[0.06]">
          <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
              <div>
                <p className="font-semibold text-foreground">
                  Pedido #{lastOrder.orderNumber} registrado com sucesso!
                  {lastOrder.replayed ? ' (Reenvio idempotente reaproveitado)' : ''}
                </p>
                <p className="text-sm text-muted-foreground">
                  Cliente: <strong>{lastOrder.customerName}</strong> · Total:{' '}
                  <strong>{formatCentsBRL(lastOrder.totalCents)}</strong> · Pagamento:{' '}
                  <strong>
                    {lastOrder.paymentStatus === 'paid' ? 'Confirmado' : 'Pendente'}
                  </strong>
                  {lastOrder.changeCents > 0
                    ? ` · Troco: ${formatCentsBRL(lastOrder.changeCents)}`
                    : ''}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {can(Permissions.PRINTING_PRINT) && tenantId && storeId && (
                <PrintActionButton
                  mode="order"
                  targetId={lastOrder.id}
                  tenantId={tenantId}
                  storeId={storeId}
                  destination="counter"
                  documentType="counter_receipt"
                  label="Imprimir cupom"
                  data-testid="pos-print-receipt-button"
                />
              )}
              <Link href="/orders">
                <Button variant="outline" size="sm">
                  Ver na Central
                </Button>
              </Link>
              <Link href="/kds">
                <Button variant="outline" size="sm">
                  Abrir KDS
                </Button>
              </Link>
              <Button variant="ghost" size="sm" onClick={() => setLastOrder(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!catalogData.capabilities.fractionalPizzaEnabled && (
        <div className="flex items-start gap-2 rounded-lg border border-border/80 bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <span>{catalogData.capabilities.fractionalPizzaLimitationNote}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 pb-24 lg:grid-cols-[1fr_420px] lg:pb-0">
        {/* Catalog Panel */}
        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-4 p-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label="Buscar produto no PDV"
                  placeholder="Buscar produto por nome ou descrição..."
                  className="pl-9"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0"
                  variant={selectedCategoryId === 'all' ? 'primary' : 'outline'}
                  onClick={() => setSelectedCategoryId('all')}
                >
                  Todas categorias
                </Button>
                {catalogData.categories.map((cat) => (
                  <Button
                    key={cat.id}
                    type="button"
                    size="sm"
                    className="shrink-0"
                    variant={selectedCategoryId === cat.id ? 'primary' : 'outline'}
                    onClick={() => setSelectedCategoryId(cat.id)}
                  >
                    {cat.name}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-3 sm:grid-cols-2">{filteredPizzas.map((pizza)=><Button type="button" variant="outline" key={pizza.id} onClick={()=>void openPizza(pizza.id)}>{pizza.name} · {pizza.priceFrom===false?'':'a partir de '}{formatCentsBRL(pizza.minPriceCents)}</Button>)}</div>
          {filteredProducts.length === 0 && filteredPizzas.length === 0 ? (
            <EmptyState
              title="Nenhum produto encontrado"
              description="Tente limpar a busca ou selecionar outra categoria no cardápio da unidade."
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  disabled={!product.available}
                  onClick={() => openProductConfig(product)}
                  data-testid={`pos-product-${product.id}`}
                  className={cn(
                    'group flex flex-col justify-between rounded-xl border border-border bg-card p-3.5 text-left transition-all',
                    product.available
                      ? 'hover:border-primary/60 hover:shadow-md active:scale-[0.99]'
                      : 'cursor-not-allowed opacity-60',
                  )}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start gap-3">
                      {product.imageUrl ? (
                        <img
                          src={product.imageUrl}
                          alt={product.name}
                          className="h-14 w-14 shrink-0 rounded-lg border border-border object-cover"
                        />
                      ) : (
                        <div className="grid h-14 w-14 shrink-0 place-items-center rounded-lg border border-border bg-muted/60 text-muted-foreground">
                          <Package className="h-6 w-6" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-foreground">{product.name}</p>
                        {product.description && (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {product.description}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2.5">
                    {product.available && product.minPriceCents !== null ? (
                      <>
                        <span className="text-sm font-bold text-primary">
                          {product.variants.filter((v) => v.available).length > 1
                            ? `A partir de ${formatCentsBRL(product.minPriceCents)}`
                            : formatCentsBRL(product.minPriceCents)}
                        </span>
                        <span className="rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary group-hover:bg-primary group-hover:text-primary-foreground">
                          {product.variants.filter((v) => v.available).length === 1 &&
                          product.modifierGroups.length === 0
                            ? '+ Adicionar'
                            : 'Selecionar'}
                        </span>
                      </>
                    ) : (
                      <Badge variant="outline" className="text-xs">
                        Indisponível na loja
                      </Badge>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Cart & Checkout Panel (desktop sidebar + accessible mobile dialog) */}
        {(() => {
          const cartCard = (
            <Card className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl lg:sticky lg:top-20 lg:max-h-none lg:overflow-visible lg:rounded-xl">
              <CardHeader className="shrink-0 border-b border-border pb-3">
                <CardTitle className="flex items-center justify-between text-base">
                  <span className="flex items-center gap-2">
                    <ShoppingCart className="h-4 w-4 text-primary" />
                    Pedido de Balcão
                  </span>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{cart.length} item(ns)</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0 lg:hidden"
                      onClick={() => setMobileCartOpen(false)}
                      aria-label="Fechar resumo do pedido"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </CardTitle>
              </CardHeader>

              <CardContent className="flex-1 space-y-5 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:overflow-visible lg:pb-4">
              {/* Customer section */}
              <div className="space-y-2 rounded-lg border border-border/80 bg-muted/30 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Cliente (Opcional)
                  </span>
                  {selectedCustomer && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCustomer(null);
                        setCustomerSearchTerm('');
                        setCustomerResults([]);
                      }}
                      className="flex items-center gap-1 text-xs font-medium text-destructive hover:underline"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      Desvincular
                    </button>
                  )}
                </div>

                {selectedCustomer ? (
                  <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm">
                    <UserCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">
                        {selectedCustomer.name}
                      </p>
                      <p className="text-xs text-muted-foreground">{selectedCustomer.phone}</p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Input
                      aria-label="Nome de identificação no balcão"
                      placeholder="Identificação balcão (opcional, ex: Cliente Balcão)"
                      value={walkInName}
                      onChange={(e) => setWalkInName(e.target.value)}
                    />
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        aria-label="Buscar cliente cadastrado"
                        placeholder="Ou vincular cliente por nome ou telefone..."
                        className="h-9 pl-8 text-xs"
                        value={customerSearchTerm}
                        onChange={(e) => setCustomerSearchTerm(e.target.value)}
                      />
                    </div>
                    {customerSearching && (
                      <p className="text-xs text-muted-foreground">Buscando clientes...</p>
                    )}
                    {customerResults.length > 0 && (
                      <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border bg-card p-1">
                        {customerResults.map((cust) => (
                          <button
                            key={cust.id}
                            type="button"
                            onClick={() => {
                              setSelectedCustomer(cust);
                              setCustomerSearchTerm('');
                              setCustomerResults([]);
                            }}
                            className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                          >
                            <span className="font-medium text-foreground">{cust.name}</span>
                            <span className="text-muted-foreground">{cust.phone}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Cart Items */}
              {cart.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  Selecione itens do cardápio ao lado para montar o pedido presencial.
                </div>
              ) : (
                <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                  {cart.map((item) => {
                    const lineUnit = item.unitPriceCents + item.extrasCents;
                    return (
                      <div
                        key={item.localId}
                        className="rounded-lg border border-border/80 bg-background p-2.5 text-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-foreground">
                              {item.productName}{' '}
                              <span className="text-xs font-normal text-muted-foreground">
                                ({item.variantName})
                              </span>
                            </p>
                            {item.itemKind==='pizza'&&<Button type="button" size="sm" variant="outline" disabled={submitting} onClick={()=>void openPizza(item.productId,item)}>Editar pizza</Button>}
                            {item.selections.length > 0 && (
                              <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                                {item.selections.map((sel) => (
                                  <li key={sel.optionId}>
                                    + {sel.quantity}× {sel.optionName}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {item.notes && (
                              <p className="mt-1 text-xs italic text-amber-700 dark:text-amber-400">
                                Obs: {item.notes}
                              </p>
                            )}
                          </div>
                          <span className="shrink-0 font-semibold text-foreground">
                            {formatCentsBRL(lineUnit * item.quantity)}
                          </span>
                        </div>

                        <div className="mt-2 flex items-center justify-between border-t border-border/50 pt-2">
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 w-9 p-0 sm:h-7 sm:w-7"
                              aria-label="Diminuir quantidade"
                              onClick={() =>
                                setCart((prev) =>
                                  prev
                                    .map((row) =>
                                      row.localId === item.localId
                                        ? { ...row, quantity: row.quantity - 1 }
                                        : row,
                                    )
                                    .filter((row) => row.quantity > 0),
                                )
                              }
                            >
                              <Minus className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                            </Button>
                            <span className="w-6 text-center text-xs font-semibold">
                              {item.quantity}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 w-9 p-0 sm:h-7 sm:w-7"
                              aria-label="Aumentar quantidade"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.map((row) =>
                                    row.localId === item.localId && row.quantity < 50
                                      ? { ...row, quantity: row.quantity + 1 }
                                      : row,
                                  ),
                                )
                              }
                            >
                              <Plus className="h-3 w-3" />
                            </Button>
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                            onClick={() =>
                              setCart((prev) => prev.filter((row) => row.localId !== item.localId))
                            }
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            Remover
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {quoteError && (
                <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {quoteError}
                </p>
              )}

              {/* Promoções, Cupom & Fidelidade no PDV */}
              {cart.length > 0 && (
                <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Cupom e Fidelidade
                  </p>
                  <div className="flex gap-2">
                    <Input
                      aria-label="Código do cupom no PDV"
                      placeholder="Código do cupom"
                      value={couponInput}
                      disabled={Boolean(appliedCouponCode)}
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    />
                    {appliedCouponCode ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setAppliedCouponCode(null);
                          setCouponInput('');
                        }}
                      >
                        Remover
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!couponInput.trim() || quoteLoading}
                        onClick={() => {
                          setAppliedCashbackCents(0);
                          setSelectedRewardId(null);
                          setAppliedCouponCode(couponInput.trim().toUpperCase());
                        }}
                      >
                        Aplicar
                      </Button>
                    )}
                  </div>
                  {selectedCustomer && customerLoyalty?.enabled && (
                    <div className="space-y-2 border-t border-border/60 pt-2 text-xs">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Cashback disponível:</span>
                        <strong className="text-foreground">
                          {formatCentsBRL(customerLoyalty.cashbackBalanceCents)}
                        </strong>
                      </div>
                      {customerLoyalty.cashbackBalanceCents > 0 && (
                        <div className="flex gap-2">
                          <Input
                            aria-label="Valor de cashback para resgatar"
                            placeholder="Ex: 5,00"
                            value={cashbackInput}
                            disabled={appliedCashbackCents > 0}
                            onChange={(e) => setCashbackInput(e.target.value)}
                          />
                          {appliedCashbackCents > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setAppliedCashbackCents(0);
                                setCashbackInput('');
                              }}
                            >
                              Remover
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const centsVal = parseBrlToCents(cashbackInput);
                                if (!centsVal || centsVal <= 0) return;
                                setAppliedCouponCode(null);
                                setSelectedRewardId(null);
                                setAppliedCashbackCents(
                                  Math.min(centsVal, customerLoyalty.cashbackBalanceCents),
                                );
                              }}
                            >
                              Usar cashback
                            </Button>
                          )}
                        </div>
                      )}
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Pontos disponíveis:</span>
                        <strong className="text-foreground">
                          {customerLoyalty.pointsBalance} pts
                        </strong>
                      </div>
                      {posRewards.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {posRewards.map((rw) => {
                            const eligible = customerLoyalty.pointsBalance >= rw.pointsCost;
                            const activeReward = selectedRewardId === rw.id;
                            return (
                              <Button
                                key={rw.id}
                                type="button"
                                size="sm"
                                variant={activeReward ? 'primary' : 'outline'}
                                disabled={!eligible}
                                onClick={() => {
                                  if (activeReward) {
                                    setSelectedRewardId(null);
                                  } else {
                                    setAppliedCouponCode(null);
                                    setAppliedCashbackCents(0);
                                    setSelectedRewardId(rw.id);
                                  }
                                }}
                              >
                                {rw.name} ({rw.pointsCost} pts)
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Totals */}
              <div className="space-y-1.5 border-t border-border pt-3 text-sm">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Subtotal</span>
                  <span>{formatCentsBRL(serverQuote?.subtotalCents ?? localTotalCents)}</span>
                </div>
                {(serverQuote?.discountCents ?? 0) > 0 && (
                  <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400">
                    <span>
                      Desconto{' '}
                      {serverQuote?.couponCode
                        ? `(${serverQuote.couponCode})`
                        : serverQuote?.cashbackRedeemedCents
                          ? '(Cashback)'
                          : serverQuote?.pointsRedeemed
                            ? `(${serverQuote.pointsRedeemed} pts)`
                            : ''}
                    </span>
                    <span>-{formatCentsBRL(serverQuote?.discountCents ?? 0)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-base font-bold text-foreground">
                  <span>Total {quoteLoading ? '(calculando...)' : ''}</span>
                  <span data-testid="pos-cart-total">{formatCentsBRL(effectiveTotalCents)}</span>
                </div>
              </div>

              {/* Payment & Checkout form */}
              <form onSubmit={(e) => void handleSubmitOrder(e)} className="space-y-4">
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Forma de pagamento
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={!catalogData.storeOrderSettings.cashEnabled}
                      variant={paymentMethod === 'cash' ? 'primary' : 'outline'}
                      onClick={() => handleSelectPaymentMethod('cash')}
                    >
                      <Banknote className="mr-1.5 h-3.5 w-3.5" />
                      Dinheiro
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!catalogData.storeOrderSettings.pixEnabled}
                      variant={paymentMethod === 'pix' ? 'primary' : 'outline'}
                      onClick={() => handleSelectPaymentMethod('pix')}
                    >
                      <QrCode className="mr-1.5 h-3.5 w-3.5" />
                      Pix
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!catalogData.storeOrderSettings.cardEnabled}
                      variant={paymentMethod === 'card' ? 'primary' : 'outline'}
                      onClick={() => handleSelectPaymentMethod('card')}
                    >
                      <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                      Cartão
                    </Button>
                  </div>
                </div>

                {paymentMethod === 'cash' && (
                  <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-3">
                    <label className="flex items-center gap-2 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={confirmPayment}
                        disabled={!catalogData.openCashSession}
                        onChange={(e) => setConfirmPayment(e.target.checked)}
                      />
                      Confirmar recebimento no caixa agora
                    </label>
                    {!catalogData.openCashSession && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        Caixa fechado: o pagamento ficará pendente até abertura do caixa em{' '}
                        <Link href="/cash" className="underline">
                          Operação de Caixa
                        </Link>
                        .
                      </p>
                    )}
                    <div className="space-y-1">
                      <label htmlFor="pos-change-for" className="text-xs text-muted-foreground">
                        Valor entregue em dinheiro (para cálculo de troco)
                      </label>
                      <Input
                        id="pos-change-for"
                        placeholder="Ex: 50,00"
                        value={changeForInput}
                        onChange={(e) => setChangeForInput(e.target.value)}
                      />
                      {parsedChangeForCents !== null && (
                        <p className="text-xs font-medium">
                          {parsedChangeForCents < effectiveTotalCents ? (
                            <span className="text-destructive">
                              Valor menor que o total ({formatCentsBRL(effectiveTotalCents)})
                            </span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              Troco a devolver: {formatCentsBRL(computedChangeCents)}
                            </span>
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {paymentMethod !== 'cash' && (
                  <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-3">
                    <label className="flex items-start gap-2 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={confirmPayment}
                        onChange={(e) => setConfirmPayment(e.target.checked)}
                      />
                      <span>
                        Confirmar pagamento já autorizado (
                        {paymentMethod === 'pix' ? 'Pix conferido' : 'Cartão aprovado na maquininha'}
                        )
                      </span>
                    </label>
                    {!confirmPayment && (
                      <p className="text-xs text-muted-foreground">
                        Sem confirmação explícita, o pedido será registrado com pagamento{' '}
                        <strong>Pendente</strong>.
                      </p>
                    )}
                    {confirmPayment && (
                      <Input
                        aria-label="Referência ou NSU do comprovante"
                        placeholder="NSU / ID do comprovante (opcional)"
                        value={proofReference}
                        onChange={(e) => setProofReference(e.target.value)}
                      />
                    )}
                  </div>
                )}

                <Input
                  aria-label="Observações gerais do pedido"
                  placeholder="Observações do pedido (opcional)"
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                />

                {submitError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {submitError}
                  </div>
                )}

                <Button
                  type="submit"
                  className="w-full"
                  size="lg"
                  disabled={!canCreateOrder || cart.length === 0 || submitting || quoteLoading}
                  data-testid="pos-submit-order"
                >
                  <Calculator className="mr-2 h-4 w-4" />
                  {submitting
                    ? 'Registrando venda...'
                    : `Finalizar Pedido · ${formatCentsBRL(effectiveTotalCents)}`}
                </Button>
              </form>
            </CardContent>
          </Card>
          );
          return (
            <>
              <div className="hidden space-y-4 lg:block">{mobileCartOpen ? null : cartCard}</div>
              <dialog
                ref={mobileCartDialogRef}
                aria-label="Pedido de Balcão"
                onClose={() => setMobileCartOpen(false)}
                onCancel={(e) => {
                  e.preventDefault();
                  setMobileCartOpen(false);
                }}
                onClick={(e) => {
                  if (e.target === e.currentTarget) setMobileCartOpen(false);
                }}
                className="m-0 mt-auto w-full max-w-none border-0 bg-transparent p-0 backdrop:bg-black/60 backdrop:backdrop-blur-sm lg:hidden"
              >
                {mobileCartOpen ? cartCard : null}
              </dialog>
            </>
          );
        })()}
      </div>

      {/* Mobile Sticky Cart Bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-3 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(0,0,0,0.08)] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              {cart.length === 0
                ? 'Nenhum item no pedido'
                : `${cart.reduce((sum, item) => sum + item.quantity, 0)} item(ns) no pedido`}
            </p>
            <p className="truncate text-base font-bold text-foreground">
              {formatCentsBRL(effectiveTotalCents)}
            </p>
          </div>
          <Button
            ref={mobileCartTriggerRef}
            type="button"
            variant="primary"
            className="min-h-11 shrink-0 px-4"
            onClick={() => {
              setConfiguringProduct(null);
              setPizzaEditor(null);
              setMobileCartOpen(true);
            }}
            data-testid="pos-mobile-open-cart"
          >
            <ShoppingCart className="mr-2 h-4 w-4" />
            {cart.length > 0 ? 'Revisar e Finalizar' : 'Abrir Pedido'}
          </Button>
        </div>
      </div>

      {activePizza&&<PizzaConfiguratorDialog detail={activePizza.detail} initial={activePizza.line?.pizza} initialQuantity={activePizza.line?.quantity} initialNotes={activePizza.line?.notes} isEditing={Boolean(activePizza.line)} mode="pos" quote={quotePizza} onClose={()=>setPizzaEditor(null)} onConfirm={(pizza,priced,quantity,notes)=>{
        const line:CartItem={localId:crypto.randomUUID(),itemKind:'pizza',pizza,productId:activePizza.detail.id,productName:activePizza.detail.name,
          variantId:priced.variantId,variantName:pizzaCompositionLines(priced).join(' · '),unitPriceCents:priced.baseCents,extrasCents:priced.extrasCents,
          quantity,notes,selections:[]};
        setCart((current)=>[...current.filter((x)=>x.localId!==activePizza.line?.localId),line]);setPizzaEditor(null);
      }}/>}
      {/* Product / Modifiers Selection Modal */}
      {configuringProduct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Configurar ${configuringProduct.name}`}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <Card className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border py-4">
              <div>
                <CardTitle className="text-lg">{configuringProduct.name}</CardTitle>
                {configuringProduct.description && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {configuringProduct.description}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfiguringProduct(null)}
                aria-label="Fechar configuração"
              >
                <X className="h-4 w-4" />
              </Button>
            </CardHeader>

            <CardContent className="flex-1 space-y-5 overflow-y-auto p-5">
              {/* Variants */}
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Tamanho / Variação
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {configuringProduct.variants
                    .filter((v) => v.available)
                    .map((variant) => (
                      <button
                        key={variant.id}
                        type="button"
                        onClick={() => setModalVariantId(variant.id)}
                        className={cn(
                          'flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm transition-colors',
                          modalVariantId === variant.id
                            ? 'border-primary bg-primary/10 font-semibold text-primary'
                            : 'border-border hover:bg-muted',
                        )}
                      >
                        <span>{variant.name}</span>
                        <span>{formatCentsBRL(variant.priceCents)}</span>
                      </button>
                    ))}
                </div>
              </div>

              {/* Modifier Groups */}
              {configuringProduct.modifierGroups.map((group) => {
                const groupSum = group.options.reduce(
                  (acc, opt) => acc + (modalSelections[opt.id] ?? 0),
                  0,
                );
                return (
                  <div key={group.id} className="space-y-2 border-t border-border pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-foreground">{group.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {group.minQuantity > 0 ? `Mínimo ${group.minQuantity} · ` : 'Opcional · '}
                          Máximo {group.maxQuantity}
                          {group.freeQuantity > 0
                            ? ` · ${group.freeQuantity} grátis (menor preço)`
                            : ''}
                        </p>
                      </div>
                      <Badge variant="outline">
                        {groupSum} / {group.maxQuantity}
                      </Badge>
                    </div>

                    <div className="space-y-2">
                      {group.options.map((opt) => {
                        const qty = modalSelections[opt.id] ?? 0;
                        const maxAllowed = Math.min(
                          group.maxPerOption,
                          opt.maxQuantity ?? group.maxPerOption,
                        );
                        const canIncrement =
                          qty < maxAllowed && groupSum < group.maxQuantity;

                        return (
                          <div
                            key={opt.id}
                            className="flex items-center justify-between rounded-lg border border-border/80 px-3 py-2"
                          >
                            <div>
                              <p className="text-sm font-medium text-foreground">{opt.name}</p>
                              <p className="text-xs text-muted-foreground">
                                {opt.priceCents > 0
                                  ? `+ ${formatCentsBRL(opt.priceCents)}`
                                  : 'Sem acréscimo'}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={qty <= 0}
                                onClick={() =>
                                  setModalSelections((prev) => ({
                                    ...prev,
                                    [opt.id]: Math.max(0, (prev[opt.id] ?? 0) - 1),
                                  }))
                                }
                              >
                                <Minus className="h-3 w-3" />
                              </Button>
                              <span className="w-5 text-center text-sm font-medium">{qty}</span>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={!canIncrement}
                                onClick={() =>
                                  setModalSelections((prev) => ({
                                    ...prev,
                                    [opt.id]: (prev[opt.id] ?? 0) + 1,
                                  }))
                                }
                              >
                                <Plus className="h-3 w-3" />
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Quantity and Notes */}
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Quantidade</span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setModalQty((q) => Math.max(1, q - 1))}
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </Button>
                    <span className="w-8 text-center font-semibold">{modalQty}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setModalQty((q) => Math.min(50, q + 1))}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <Input
                  placeholder="Observações deste item (ex: sem cebola, ponto da carne)"
                  value={modalNotes}
                  onChange={(e) => setModalNotes(e.target.value)}
                />
              </div>

              {modalPreview?.error && (
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  {modalPreview.error}
                </p>
              )}
            </CardContent>

            <div className="flex items-center justify-between border-t border-border bg-muted/20 p-4">
              <div>
                <p className="text-xs text-muted-foreground">Subtotal do item</p>
                <p className="text-lg font-bold text-foreground">
                  {formatCentsBRL((modalPreview?.totalCents ?? 0) * modalQty)}
                </p>
              </div>
              <Button
                type="button"
                disabled={!modalPreview?.valid}
                onClick={handleConfirmModalItem}
              >
                Adicionar ao pedido
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
