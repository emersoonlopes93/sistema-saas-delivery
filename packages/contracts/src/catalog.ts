import { z } from 'zod';

const name = z.string().trim().min(2).max(120);
const slug = z.string().min(1).max(120).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const cents = z.number().int().min(0).max(100_000_000);
const position = z.number().int().min(0).max(1_000_000).default(0);
const expectedUpdatedAt = z.string().min(10).max(60).optional();
export const productSalesModeSchema = z.object({ mode: z.enum(['single','options']), priceCents: cents.nullable(), expectedUpdatedAt: z.string().datetime({ offset: true }), expectedVariantUpdatedAt: z.string().datetime({ offset: true }).nullable().optional() }).strict()
  .refine(value => value.mode !== 'single' || value.priceCents !== null, { message: 'Informe o preço único.' });
export const categoryDefaultProductKindSchema = z.enum(['simple', 'pizza', 'combo', 'mixed']);
export type CategoryDefaultProductKind = z.infer<typeof categoryDefaultProductKindSchema>;
export const duplicateProductSchema = z.object({ requestId: z.string().uuid() }).strict();
export const categoryInputSchema = z.object({ name, slug, description: z.string().max(1000).nullable().optional(), position, active: z.boolean().default(true), default_product_kind: categoryDefaultProductKindSchema.optional(), expectedUpdatedAt }).strict();
export const unifiedCatalogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  categoryId: z.string().uuid().optional(),
  productKind: z.enum(['all', 'simple', 'pizza', 'combo']).optional(),
  status: z.enum(['active', 'paused', 'draft', 'archived']).optional(),
  availability: z.enum(['available', 'unavailable', 'unsellable']).optional(),
  search: z.string().trim().max(100).default(''),
}).strict();
export type UnifiedCatalogQuery = z.infer<typeof unifiedCatalogQuerySchema>;

export interface CatalogCategoryOverviewItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  position: number;
  active: boolean;
  default_product_kind: CategoryDefaultProductKind;
  updated_at?: string;
  product_count: number;
  active_product_count: number;
  simple_count: number;
  pizza_count: number;
  combo_count: number;
}

export interface CatalogCategoriesOverviewResponse {
  items: CatalogCategoryOverviewItem[];
  counts: {
    total: number;
    active: number;
    paused: number;
    draft: number;
    archived: number;
    unavailable_in_store: number;
    simple: number;
    pizza: number;
    combo: number;
    flavors_total: number;
    flavors_active: number;
  };
}

export interface UnifiedCatalogItem {
  id: string;
  product_kind: 'simple' | 'pizza' | 'combo';
  name: string;
  draft_name: string | null;
  description: string | null;
  category_id: string;
  category_name: string;
  category_active: boolean;
  category_position: number;
  category_default_kind: CategoryDefaultProductKind;
  position: number;
  sales_mode?: 'single' | 'options';
  image_url: string | null;
  updated_at?: string;
  commercial_status: 'draft' | 'active' | 'paused' | 'archived';
  raw_status: string;
  available_in_store: boolean;
  sellable_now: boolean;
  unavailable_reason: string | null;
  min_price_cents: number | null;
  max_price_cents: number | null;
  price_from: boolean;
  savings_cents: number;
  variants_count: number;
  modifier_groups_count: number;
  sizes_count: number;
  flavors_count: number;
  active_flavors_count: number;
  revision: number;
  published_version: number;
  has_unpublished_changes: boolean;
  pricing_policy: string | null;
  store_revision: number;
  combo_base_price_cents: number | null;
  combo_store_override_cents: number | null;
  combo_groups_count: number;
  combo_summary: string | null;
}

export interface UnifiedCatalogResponse {
  items: UnifiedCatalogItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface ModifierOptionSummaryItem {
  id: string;
  group_id: string;
  name: string;
  description: string | null;
  price_cents: number;
  max_quantity: number | null;
  position: number;
  active: boolean;
  updated_at?: string;
  /** MVP-17.4: Campos opcionais de personalização no contexto de um produto específico */
  default_price_cents?: number;
  override_price_cents?: number | null;
  default_max_quantity?: number | null;
  override_max_quantity?: number | null;
  default_active?: boolean;
  override_active?: boolean | null;
  default_position?: number;
  override_position?: number | null;
  has_custom_override?: boolean;
}

export interface ProductModifierGroupRuleValues {
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  active: boolean;
  position: number;
}

export interface ProductModifierGroupCustomRules {
  min_quantity: number | null;
  max_quantity: number | null;
  free_quantity: number | null;
  max_per_option: number | null;
  active: boolean;
  position: number;
  display_name?: string | null;
  display_description?: string | null;
}

export interface ModifierGroupLinkedProductItem {
  id: string;
  name: string;
  product_kind: 'simple' | 'pizza' | 'combo';
  status: string;
}

export interface ModifierGroupOverviewItem {
  id: string;
  name: string;
  description: string | null;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  position: number;
  active: boolean;
  updated_at?: string;
  options_count: number;
  active_options_count: number;
  option_preview_names: string[];
  linked_products_count: number;
  linked_product_names: string[];
  is_shared: boolean;
  duplicate_name_count: number;
  pizza_sizes?: string[];
  inherited_from_product_name?: string | null;
  options?: ModifierOptionSummaryItem[];
  /** MVP-17.4: Regras efetivas e personalizadas quando carregado no contexto de um produto */
  has_custom_rules?: boolean;
  link_active?: boolean;
  link_position?: number;
  display_name?: string | null;
  display_description?: string | null;
  default_name?: string;
  default_description?: string | null;
  default_rules?: ProductModifierGroupRuleValues;
  custom_rules?: ProductModifierGroupCustomRules;
}

export interface ProductComplementsResponse {
  productId: string;
  productKind: 'simple' | 'pizza' | 'combo';
  scope: 'global_tenant';
  scopeNotice: string;
  groups: ModifierGroupOverviewItem[];
}
export const productInputSchema = z.object({ id: z.string().uuid().optional(), name: name.max(120), category_id: z.string().uuid(), description: z.string().max(4000).nullable().optional(), internal_code: z.string().max(100).nullable().optional(), status: z.enum(['draft','active','inactive','archived']).default('draft').refine(s => s === 'draft', { message: 'Novo produto deve ser criado exclusivamente como rascunho (draft). Para ativá-lo, utilize a rota de publicação.' }), position }).strict();
export const updateProductInputSchema = z.object({ name: name.max(120), category_id: z.string().uuid(), description: z.string().max(4000).nullable().optional(), internal_code: z.string().max(100).nullable().optional(), status: z.enum(['draft','active','inactive','archived']).optional(), position: position.optional(), expectedUpdatedAt: z.string().optional() }).strict();
export const publishProductInputSchema = z.object({ expectedUpdatedAt: z.string().optional() }).strict().optional();
const variantFields = { name, sku: z.string().max(100).nullable().optional(), price_cents: cents, active: z.boolean().default(true), position };
export const createVariantInputSchema = z.object({ ...variantFields, id: z.string().uuid().optional() }).strict();
export const variantInputSchema = z.object({ ...variantFields, expectedUpdatedAt }).strict();
export const groupInputSchema = z.object({ name, description: z.string().max(1000).nullable().optional(), min_quantity: z.number().int().min(0), max_quantity: z.number().int().min(1).max(100), free_quantity: z.number().int().min(0), max_per_option: z.number().int().min(1), active: z.boolean().default(true), position, expectedUpdatedAt }).strict().refine(v => v.min_quantity <= v.max_quantity && v.free_quantity <= v.max_quantity && v.max_per_option <= v.max_quantity, { message: 'Limites do grupo são inconsistentes' });
export const optionInputSchema = z.object({ name, description: z.string().max(1000).nullable().optional(), price_cents: cents, max_quantity: z.number().int().min(1).max(100).nullable().optional(), active: z.boolean().default(true), position, expectedUpdatedAt }).strict();

export const productModifierOptionOverrideInputSchema = z
  .object({
    option_id: z.string().uuid(),
    price_cents: cents.nullable().optional(),
    max_quantity: z.number().int().min(1).max(100).nullable().optional(),
    active: z.boolean().nullable().optional(),
    position: z.number().int().min(0).max(1_000_000).nullable().optional(),
  })
  .strict();

export type ProductModifierOptionOverrideInput = z.infer<
  typeof productModifierOptionOverrideInputSchema
>;

export const productModifierGroupRulesInputSchema = z
  .object({
    min_quantity: z.number().int().min(0).max(100).nullable().optional(),
    max_quantity: z.number().int().min(1).max(100).nullable().optional(),
    free_quantity: z.number().int().min(0).max(100).nullable().optional(),
    max_per_option: z.number().int().min(1).max(100).nullable().optional(),
    display_name: z.string().trim().min(2).max(120).nullable().optional(),
    display_description: z.string().trim().max(1000).nullable().optional(),
    active: z.boolean().optional(),
    position: z.number().int().min(0).max(1_000_000).optional(),
    resetToDefault: z.boolean().optional(),
    options: z.array(productModifierOptionOverrideInputSchema).max(200).optional(),
  })
  .strict()
  .refine(
    (v) => {
      if (v.max_quantity != null && v.min_quantity != null && v.min_quantity > v.max_quantity) {
        return false;
      }
      if (v.max_quantity != null && v.free_quantity != null && v.free_quantity > v.max_quantity) {
        return false;
      }
      if (
        v.max_quantity != null &&
        v.max_per_option != null &&
        v.max_per_option > v.max_quantity
      ) {
        return false;
      }
      return true;
    },
    { message: 'Os limites mínimo, máximo, grátis e por item são inconsistentes.' },
  );

export type ProductModifierGroupRulesInput = z.infer<typeof productModifierGroupRulesInputSchema>;

export const reorderProductModifierGroupsInputSchema = z
  .object({
    groupIds: z.array(z.string().uuid()).min(1).max(200),
  })
  .strict()
  .refine((v) => new Set(v.groupIds).size === v.groupIds.length, {
    message: 'A lista de grupos não pode conter itens duplicados.',
  });

export type ReorderProductModifierGroupsInput = z.infer<
  typeof reorderProductModifierGroupsInputSchema
>;

export const storeVariantInputSchema = z.object({ available: z.boolean(), price_override_cents: cents.nullable().optional() }).strict();
export const pricingRequestSchema = z.object({ variantId: z.string().uuid(), selections: z.array(z.object({ optionId: z.string().uuid(), quantity: z.number().int().min(1).max(100) }).strict()).max(100) }).strict().refine(v => new Set(v.selections.map(s => s.optionId)).size === v.selections.length, { message: 'Opções duplicadas' });
