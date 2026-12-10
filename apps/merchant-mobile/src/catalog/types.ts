import type {
  CatalogCategoriesOverviewResponse,
  CatalogCategoryOverviewItem,
  CategoryDefaultProductKind,
  ConversionOverviewResponse,
  ConversionRuleView,
  ModifierGroupOverviewItem,
  ModifierOptionSummaryItem,
  ProductComplementsResponse,
  UnifiedCatalogItem,
  UnifiedCatalogResponse,
} from "@saas/contracts";

export type {
  CatalogCategoriesOverviewResponse,
  CatalogCategoryOverviewItem,
  CategoryDefaultProductKind,
  ConversionOverviewResponse,
  ConversionRuleView,
  ModifierGroupOverviewItem,
  ModifierOptionSummaryItem,
  ProductComplementsResponse,
  UnifiedCatalogItem,
  UnifiedCatalogResponse,
};

export interface ProductRecord {
  id: string;
  name: string;
  category_id: string;
  description: string | null;
  internal_code: string | null;
  status: "draft" | "active" | "inactive" | "archived";
  position: number;
  product_kind?: "simple" | "pizza" | "combo";
  sales_mode?: "single" | "options";
  image_path?: string | null;
  updated_at?: string;
}

export interface VariantStoreAvailability {
  variant_id: string;
  available: boolean;
  price_override_cents: number | null;
}

export interface VariantWithAvailability {
  id: string;
  product_id: string;
  name: string;
  sku: string | null;
  price_cents: number;
  active: boolean;
  position: number;
  updated_at?: string;
  availability: VariantStoreAvailability | null;
}

export interface ReadinessCheck {
  id: string;
  label: string;
  section: "basics" | "variants" | "modifiers" | "availability";
  status: "ok" | "warning" | "error";
  message: string;
}

export interface ProductReadinessResponse {
  productId: string;
  status: string;
  isPublishable: boolean;
  checks: ReadinessCheck[];
}

export interface CreationContextResponse {
  singleStore: boolean;
}

export interface LabelRecord {
  id: string;
  name: string;
  tone: "neutral" | "highlight" | "success" | "warning" | "info";
  active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ShowcaseSchedule {
  validFrom: string | null;
  validUntil: string | null;
  daysOfWeek: number[] | null;
  timeStart: string | null;
  timeEnd: string | null;
}

export interface ShowcaseListItem {
  id: string;
  name: string;
  kind:
    | "manual"
    | "featured"
    | "recommended"
    | "custom"
    | "best_sellers"
    | "new_arrivals"
    | "combos"
    | "offers";
  status: "draft" | "active" | "paused" | "archived";
  maxItems: number;
  sortMode: "manual" | "name" | "price_asc" | "price_desc";
  periodDays: number;
  minEvidence: number;
  position: number;
  revision: number;
  appliesToStore: boolean;
  itemCount: number;
  label: { id: string; name: string; tone: string } | null;
  schedule: ShowcaseSchedule;
  updatedAt?: string;
}

export interface ShowcaseDetail extends ShowcaseListItem {
  labelId: string | null;
  productIds: string[];
}

export interface ShowcasePreviewResponse {
  items: Array<{
    productId: string;
    name: string;
    priceCents: number | null;
    imageUrl?: string | null;
  }>;
}

export interface StoreSummary {
  id: string;
  name: string;
  slug: string;
  status: string;
}
