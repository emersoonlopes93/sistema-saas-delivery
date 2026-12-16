import type {
  CommercialRoundingMode,
  PricingCatalogStatus,
  PricingChannel,
  PricingCostReferenceMode,
  SmartPricingResult,
} from '@saas/contracts';

export const CHANNEL_LABELS: Record<PricingChannel, string> = {
  storefront: 'Cardápio próprio',
  pos: 'PDV / Balcão',
  ifood: 'iFood',
  '99food': '99Food',
  local_other: 'Outro canal local',
};

export const DELIVERY_MODE_LABELS: Record<string, string> = {
  any: 'Qualquer modalidade',
  own_delivery: 'Entrega própria',
  pickup: 'Retirada no balcão',
  marketplace_delivery: 'Entrega parceira (marketplace)',
};

export const PAYMENT_MODE_LABELS: Record<string, string> = {
  any: 'Qualquer pagamento',
  online: 'Pagamento online',
  pix: 'Pix',
  card: 'Cartão',
  cash: 'Dinheiro',
  marketplace_paid: 'Pagamento via marketplace',
};

export const COST_REF_LABELS: Record<PricingCostReferenceMode, string> = {
  store_average_cost: 'Custo médio do estoque da loja',
  latest_purchase_replacement: 'Custo de reposição (última compra)',
  manual_simulation: 'Custo manual (simulação hipotética)',
};

export const ROUNDING_LABELS: Record<CommercialRoundingMode, string> = {
  none: 'Exato (centavos)',
  ending_90: 'Terminar em ,90',
  ending_99: 'Terminar em ,99',
};

export const STATUS_META: Record<
  PricingCatalogStatus,
  { label: string; badgeClass: string; description: string }
> = {
  margin_ok: {
    label: 'Saudável',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    description: 'Margem de contribuição dentro ou acima da meta configurada.',
  },
  below_target: {
    label: 'Abaixo da meta',
    badgeClass: 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300',
    description: 'Margem positiva, porém abaixo da meta desejada para o canal.',
  },
  negative_contribution: {
    label: 'Margem negativa',
    badgeClass: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
    description: 'Contribuição negativa: o preço atual não cobre custo direto e taxas.',
  },
  missing_recipe: {
    label: 'Sem ficha técnica',
    badgeClass: 'border-slate-500/30 bg-slate-500/15 text-slate-700 dark:text-slate-300',
    description: 'Cadastre a ficha técnica do item para calcular o CMV.',
  },
  incomplete_cost: {
    label: 'Custo incompleto',
    badgeClass: 'border-orange-500/35 bg-orange-500/15 text-orange-800 dark:text-orange-300',
    description: 'Há insumos sem custo conhecido ou valorização parcial na loja.',
  },
  incomplete_profile: {
    label: 'Perfil incompleto',
    badgeClass: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
    description: 'Configure o perfil de taxas e meta para este canal.',
  },
  external_price_unavailable: {
    label: 'Preço externo indisponível',
    badgeClass: 'border-sky-500/30 bg-sky-500/15 text-sky-700 dark:text-sky-300',
    description: 'Preço praticado no marketplace não está vinculado localmente.',
  },
  archived: {
    label: 'Arquivado',
    badgeClass: 'border-muted-foreground/30 bg-muted text-muted-foreground',
    description: 'Produto arquivado no catálogo.',
  },
};

export interface ChannelProfileDto {
  id: string;
  tenantId: string;
  storeId: string;
  channel: PricingChannel;
  deliveryMode: string;
  paymentMode: string;
  name: string;
  commissionBps: number | null;
  commissionBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  paymentFeeBps: number | null;
  paymentFeeBase: 'gross_price' | 'net_after_merchant_discount' | 'gross_plus_delivery';
  estimatedTaxBps: number | null;
  taxBase: 'gross_price' | 'net_after_merchant_discount';
  otherVariableBps: number | null;
  merchantDiscountBps: number | null;
  fixedFeePerOrderCents: number | null;
  merchantDeliverySubsidyCents: number | null;
  otherFixedPerOrderCents: number | null;
  targetContributionMarginBps: number | null;
  revision: number;
  effectiveFrom: string;
  sourceNote: string | null;
  notes: string | null;
  active: boolean;
  updatedAt: string;
}

export interface PricingCatalogItemDto {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  displayName?: string;
  productKind?: string;
  categoryId: string | null;
  categoryName: string | null;
  status: PricingCatalogStatus;
  priceScope?: string;
  currentPriceCents: number | null;
  referenceLocalPriceCents?: number | null;
  variantUpdatedAt: string | null;
  directCostCents: number | null;
  costCoverage: 'complete' | 'partial' | 'unavailable';
  hasPackagingInRecipe: boolean;
  configurableWarning: string | null;
  costRangeCents: { minCents: number; maxCents: number; exactBounds: boolean } | null;
  breakEvenPriceCents: number | null;
  suggestedPriceCents: number | null;
  targetMarginBps: number | null;
  currentMarginPercent: number | null;
  currentContributionCents: number | null;
  currentMarkupPercent: number | null;
  priceDifferenceCents: number | null;
  productSettings?: {
    extraPackagingCents: number;
    estimatedLossBps: number;
    otherVariableUnitCents: number;
    packagingAlreadyInRecipe: boolean;
    lossAlreadyInYield: boolean;
    targetMarginOverrideBps: number | null;
  } | null;
}

export interface PricingOverviewResponse {
  channel: PricingChannel;
  activeProfilesCount: number;
  statusCounts: Record<PricingCatalogStatus, number>;
  totalAnalyzedProducts: number;
  externalMappingsCount: number;
  mappingsWithoutRecipeCount: number;
}

export interface PricingSimulationRecord {
  id: string;
  simulation_kind: string;
  channel: PricingChannel;
  cost_reference_mode: string;
  result_snapshot: Record<string, any>;
  created_at: string;
}

export interface PricingCatalogResponse {
  channel: PricingChannel;
  costReferenceMode: PricingCostReferenceMode;
  profile: ChannelProfileDto | null;
  items: PricingCatalogItemDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface PricingCompareResponse {
  productId: string;
  variantId: string | null;
  productName: string;
  localPriceCents: number | null;
  cost: {
    directCostCents: number | null;
    costCoverage: 'complete' | 'partial' | 'unavailable';
    referenceSourceLabel: string;
    referenceDate: string | null;
    configurableWarning: string | null;
  };
  comparisons: Array<{
    profile: ChannelProfileDto;
    pricing: SmartPricingResult;
  }>;
}

export interface PricingMappingsCoverageResponse {
  totalMappings: number;
  mappingsWithRecipeCount: number;
  mappingsWithoutRecipeCount: number;
  items: Array<{
    id: string;
    provider: string;
    externalProductId: string;
    externalProductName: string | null;
    productId: string | null;
    variantId: string | null;
    productName: string | null;
    hasLocalRecipe: boolean;
  }>;
}

export function formatBpsPercent(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '—';
  return `${(bps / 100).toFixed(2).replace('.', ',')}%`;
}

export function formatMoneyCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—';
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
