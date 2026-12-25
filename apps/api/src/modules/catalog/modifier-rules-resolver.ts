import type { SupabaseClient } from '@supabase/supabase-js';

export interface ProductGroupLinkRow {
  product_id: string;
  group_id: string;
  position?: number | null;
  min_quantity?: number | null;
  max_quantity?: number | null;
  free_quantity?: number | null;
  max_per_option?: number | null;
  active?: boolean | null;
  display_name?: string | null;
  display_description?: string | null;
}

export interface ProductGroupOptionOverrideRow {
  product_id: string;
  group_id: string;
  option_id: string;
  price_cents?: number | null;
  max_quantity?: number | null;
  active?: boolean | null;
  position?: number | null;
}

export interface EffectiveModifierOption {
  id: string;
  group_id: string;
  name: string;
  description: string | null;
  price_cents: number;
  max_quantity: number | null;
  position: number;
  active: boolean;
  updated_at?: string;
  default_price_cents: number;
  override_price_cents: number | null;
  default_max_quantity: number | null;
  override_max_quantity: number | null;
  default_active: boolean;
  override_active: boolean | null;
  default_position: number;
  override_position: number | null;
  has_custom_override: boolean;
}

export interface EffectiveModifierGroup {
  id: string;
  name: string;
  description: string | null;
  default_name: string;
  default_description: string | null;
  display_name: string | null;
  display_description: string | null;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  position: number;
  active: boolean;
  updated_at?: string;
  link_active: boolean;
  link_position: number;
  has_custom_rules: boolean;
  default_rules: {
    min_quantity: number;
    max_quantity: number;
    free_quantity: number;
    max_per_option: number;
    active: boolean;
    position: number;
  };
  custom_rules: {
    min_quantity: number | null;
    max_quantity: number | null;
    free_quantity: number | null;
    max_per_option: number | null;
    active: boolean;
    position: number;
    display_name: string | null;
    display_description: string | null;
  };
  options: EffectiveModifierOption[];
}

/**
 * Resolve as regras efetivas de um grupo de complementos vinculado a um produto,
 * mesclando os padrões da lista compartilhada (`catalog_modifier_groups` / `catalog_modifier_options`)
 * com os ajustes específicos do produto (`catalog_product_groups` / `catalog_product_group_options`).
 *
 * Regras:
 * - Qualquer campo NULL no vínculo herda o padrão da lista compartilhada.
 * - Pausar na lista compartilhada (`active=false`) prevalece sobre qualquer produto (segurança operacional).
 * - Pausar no vínculo (`link.active=false` ou `override.active=false`) pausa apenas naquele produto.
 */
export function resolveEffectiveGroupForProduct(
  group: Record<string, any>,
  link: ProductGroupLinkRow,
  rawOptions: Array<Record<string, any>>,
  overridesByOptionId: Map<string, ProductGroupOptionOverrideRow>,
): EffectiveModifierGroup {
  const defaultMin = Number(group.min_quantity ?? 0);
  const defaultMax = Number(group.max_quantity ?? 1);
  const defaultFree = Number(group.free_quantity ?? 0);
  const defaultMaxPerOpt = Number(group.max_per_option ?? 1);
  const defaultActive = group.active !== false;
  const defaultPos = Number(group.position ?? 0);

  const defaultName = String(group.name ?? '');
  const defaultDescription = group.description ?? null;
  const customDisplayName =
    typeof link.display_name === 'string' && link.display_name.trim().length > 0
      ? link.display_name.trim()
      : null;
  const customDisplayDescription =
    typeof link.display_description === 'string' && link.display_description.trim().length > 0
      ? link.display_description.trim()
      : null;

  const customMin = typeof link.min_quantity === 'number' ? link.min_quantity : null;
  const customMax = typeof link.max_quantity === 'number' ? link.max_quantity : null;
  const customFree = typeof link.free_quantity === 'number' ? link.free_quantity : null;
  const customMaxPerOpt = typeof link.max_per_option === 'number' ? link.max_per_option : null;
  const linkActive = link.active !== false;
  const linkPosition = typeof link.position === 'number' ? link.position : defaultPos;

  const effMin = customMin ?? defaultMin;
  const effMax = customMax ?? defaultMax;
  const effFree = customFree ?? defaultFree;
  const effMaxPerOpt = customMaxPerOpt ?? defaultMaxPerOpt;
  const effActive = defaultActive && linkActive;

  let anyOptionOverride = false;
  const options: EffectiveModifierOption[] = rawOptions
    .map((opt) => {
      const optId = String(opt.id);
      const ov = overridesByOptionId.get(optId);
      const defPrice = Number(opt.price_cents ?? 0);
      const defMaxQty = typeof opt.max_quantity === 'number' ? opt.max_quantity : null;
      const defActive = opt.active !== false;
      const defPos = Number(opt.position ?? 0);

      const ovPrice = typeof ov?.price_cents === 'number' ? ov.price_cents : null;
      const ovMaxQty = typeof ov?.max_quantity === 'number' ? ov.max_quantity : null;
      const ovActive = typeof ov?.active === 'boolean' ? ov.active : null;
      const ovPos = typeof ov?.position === 'number' ? ov.position : null;

      const hasOverride =
        ovPrice !== null || ovMaxQty !== null || ovActive !== null || ovPos !== null;
      if (hasOverride) anyOptionOverride = true;

      return {
        id: optId,
        group_id: String(opt.group_id ?? group.id),
        name: String(opt.name ?? ''),
        description: opt.description ?? null,
        price_cents: ovPrice ?? defPrice,
        max_quantity: ovMaxQty ?? defMaxQty,
        position: ovPos ?? defPos,
        active: defActive && (ovActive ?? true),
        ...(opt.updated_at ? { updated_at: String(opt.updated_at) } : {}),
        default_price_cents: defPrice,
        override_price_cents: ovPrice,
        default_max_quantity: defMaxQty,
        override_max_quantity: ovMaxQty,
        default_active: defActive,
        override_active: ovActive,
        default_position: defPos,
        override_position: ovPos,
        has_custom_override: hasOverride,
      };
    })
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'pt-BR'));

  const hasCustomRules =
    customMin !== null ||
    customMax !== null ||
    customFree !== null ||
    customMaxPerOpt !== null ||
    customDisplayName !== null ||
    customDisplayDescription !== null ||
    !linkActive ||
    anyOptionOverride;

  return {
    id: String(group.id),
    name: customDisplayName ?? defaultName,
    description: customDisplayDescription ?? defaultDescription,
    default_name: defaultName,
    default_description: defaultDescription,
    display_name: customDisplayName,
    display_description: customDisplayDescription,
    min_quantity: effMin,
    max_quantity: effMax,
    free_quantity: effFree,
    max_per_option: effMaxPerOpt,
    position: linkPosition,
    active: effActive,
    ...(group.updated_at ? { updated_at: String(group.updated_at) } : {}),
    link_active: linkActive,
    link_position: linkPosition,
    has_custom_rules: hasCustomRules,
    default_rules: {
      min_quantity: defaultMin,
      max_quantity: defaultMax,
      free_quantity: defaultFree,
      max_per_option: defaultMaxPerOpt,
      active: defaultActive,
      position: defaultPos,
    },
    custom_rules: {
      min_quantity: customMin,
      max_quantity: customMax,
      free_quantity: customFree,
      max_per_option: customMaxPerOpt,
      active: linkActive,
      position: linkPosition,
      display_name: customDisplayName,
      display_description: customDisplayDescription,
    },
    options,
  };
}

/**
 * Carrega overrides de opções por produto de forma resiliente (retorna mapa vazio caso
 * a tabela ainda não exista em ambientes/mocks anteriores à migration #87).
 */
export async function loadProductOptionOverrides(
  db: SupabaseClient,
  tenantId: string,
  productIds: string[],
): Promise<Map<string, Map<string, ProductGroupOptionOverrideRow>>> {
  const byProductAndGroup = new Map<string, Map<string, ProductGroupOptionOverrideRow>>();
  if (productIds.length === 0) return byProductAndGroup;

  const query = db
    .from('catalog_product_group_options')
    .select('product_id,group_id,option_id,price_cents,max_quantity,active,position')
    .eq('tenant_id', tenantId);

  const res =
    productIds.length === 1
      ? await query.eq('product_id', productIds[0]!)
      : await query.in('product_id', productIds);

  if (res.error) {
    // Graceful fallback para bancos pré-migration #87 ou mocks parciais em testes legados
    if (['42P01', 'PGRST205'].includes(String(res.error.code ?? ''))) {
      return byProductAndGroup;
    }
    return byProductAndGroup;
  }

  for (const row of (res.data ?? []) as ProductGroupOptionOverrideRow[]) {
    const key = `${row.product_id}::${row.group_id}`;
    let optMap = byProductAndGroup.get(key);
    if (!optMap) {
      optMap = new Map();
      byProductAndGroup.set(key, optMap);
    }
    optMap.set(String(row.option_id), row);
  }
  return byProductAndGroup;
}
