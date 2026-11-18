import type { IntegrationProvider } from '@saas/contracts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ResolutionReason =
  | 'missing_code'
  | 'duplicate_code'
  | 'ambiguous_multiple_variants'
  | 'inactive_product'
  | 'unavailable_in_store'
  | 'code_not_found';

export interface ExternalOrderModifierInput {
  externalModifierOptionId?: string | null;
  externalCode?: string | null;
  sku?: string | null;
  name: string;
  quantity?: number;
  unitPriceCents?: number;
}

export interface ExternalOrderItemInput {
  externalProductId?: string | null;
  externalVariantId?: string | null;
  externalCode?: string | null;
  sku?: string | null;
  appItemId?: string | null;
  itemId?: string | null;
  app_item_id?: string | null;
  app_spu_id?: string | null;
  sku_id?: string | null;
  app_sku_id?: string | null;
  item_id?: string | null;
  name: string;
  variantName?: string | null;
  quantity?: number;
  unitPriceCents?: number;
  totalCents?: number;
  notes?: string | null;
  modifiers?: ExternalOrderModifierInput[];
}

export interface ResolvedOrderModifier {
  externalModifierOptionId: string | null;
  optionId: string | null;
  name: string;
  quantity: number;
  unitPriceCents: number;
  isUnmapped: boolean;
}

export interface ResolvedOrderItem {
  externalProductId: string;
  productId: string | null;
  variantId: string | null;
  productName: string;
  variantName: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  notes: string | null;
  isUnmapped: boolean;
  resolutionSource:
  | 'explicit_mapping'
  | 'auto_variant_sku'
  | 'auto_product_code'
  | 'unresolved';
  resolutionReason: ResolutionReason | null;
  modifiers: ResolvedOrderModifier[];
}

export interface ResolveExternalOrderCatalogResult {
  hasUnmappedItems: boolean;
  hasUnmappedModifiers: boolean;
  items: ResolvedOrderItem[];
}

type CatalogProductRow = {
  id: string;
  name: string;
  internal_code: string | null;
  status: string;
};

type CatalogVariantRow = {
  id: string;
  product_id: string;
  name: string;
  sku: string | null;
  active: boolean;
};

type StoreVariantRow = {
  store_id: string;
  variant_id: string;
  available: boolean;
};

type ModifierOptionRow = {
  id: string;
  group_id: string;
  name: string;
  active: boolean;
};

function normCode(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

/**
 * Resolvedor determinístico centralizado de produtos, variações e complementos
 * para integrações de marketplace (`99food` e futuramente `ifood`).
 *
 * Regras estritas de segurança:
 * 1. Nunca faz matching aproximado por nome.
 * 2. Nunca escolhe arbitrariamente a primeira variação de um produto com múltiplos tamanhos.
 * 3. Rejeita códigos duplicados, inativos ou indisponíveis na loja.
 * 4. Restringe toda resolução ao par `(tenantId, storeId)`.
 */
export class IntegrationCatalogResolver {
  constructor(private readonly db: any) { }

  async resolveOrderItems(params: {
    tenantId: string;
    storeId: string;
    provider: IntegrationProvider;
    items: ExternalOrderItemInput[];
    persistAutoMappings?: boolean;
  }): Promise<ResolveExternalOrderCatalogResult> {
    const { tenantId, storeId, provider, items } = params;
    const persistAutoMappings = params.persistAutoMappings !== false;

    const { data: mappingsRaw } = await this.db
      .from('integration_product_mappings')
      .select(
        'external_product_id,external_variant_id,external_modifier_option_id,product_id,variant_id,modifier_option_id,catalog_products(name,status),catalog_variants(name,sku,active),catalog_modifier_options(name,active)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', provider)
      .eq('active', true);

    const productMaps = new Map<string, any>();
    const modifierMaps = new Map<string, any>();
    const globalModifierMaps = new Map<string, any>();

    for (const m of mappingsRaw ?? []) {
      const extProd = normCode((m as any).external_product_id) ?? '';
      const extVar = normCode((m as any).external_variant_id) ?? '';
      const extMod = normCode((m as any).external_modifier_option_id);

      if (extMod || (m as any).modifier_option_id) {
        if (extMod) {
          modifierMaps.set(`${extProd}::${extMod}`, m);
          if (!globalModifierMaps.has(extMod)) {
            globalModifierMaps.set(extMod, m);
          }
        }
      } else {
        productMaps.set(`${extProd}::${extVar}`, m);
      }
    }

    // Carregar catálogo do tenant para correspondência automática determinística (Regra 2)
    const [{ data: productsRaw }, { data: variantsRaw }] = await Promise.all([
      this.db
        .from('catalog_products')
        .select('id,name,internal_code,status')
        .eq('tenant_id', tenantId),
      this.db
        .from('catalog_variants')
        .select('id,product_id,name,sku,active')
        .eq('tenant_id', tenantId),
    ]);

    const catalogProducts: CatalogProductRow[] = Array.isArray(productsRaw) ? productsRaw : [];
    const catalogVariants: CatalogVariantRow[] = Array.isArray(variantsRaw) ? variantsRaw : [];

    const productById = new Map<string, CatalogProductRow>();
    for (const p of catalogProducts) {
      productById.set(String(p.id), p);
    }

    const variantsByProductId = new Map<string, CatalogVariantRow[]>();
    const variantById = new Map<string, CatalogVariantRow>();
    for (const v of catalogVariants) {
      variantById.set(String(v.id), v);
      const list = variantsByProductId.get(String(v.product_id)) ?? [];
      list.push(v);
      variantsByProductId.set(String(v.product_id), list);
    }

    // Disponibilidade por loja (`catalog_store_variants`):
    // Se uma variação possuir registro para a `storeId`, `available` precisa ser `true`.
    // Se possuir registros apenas em OUTRAS lojas do tenant (sem registro para `storeId`), não está publicada nesta loja.
    // Se não houver nenhum registro de disponibilidade em loja (ex.: mocks de catálogo), considera elegível quando produto/variação estão ativos.
    const explicitVariantIds = new Set<string>();
    for (const m of mappingsRaw ?? []) {
      if ((m as any).variant_id) explicitVariantIds.add(String((m as any).variant_id));
    }
    const allVariantIds = Array.from(
      new Set<string>([...catalogVariants.map((v) => String(v.id)), ...explicitVariantIds]),
    );

    const storeAvailabilityRows: StoreVariantRow[] = [];
    if (allVariantIds.length > 0) {
      const { data: svRaw } = await this.db
        .from('catalog_store_variants')
        .select('store_id,variant_id,available')
        .eq('tenant_id', tenantId)
        .in('variant_id', allVariantIds);

      if (Array.isArray(svRaw)) {
        for (const r of svRaw) {
          if (r && r.variant_id) {
            storeAvailabilityRows.push({
              store_id: String(r.store_id ?? storeId),
              variant_id: String(r.variant_id),
              available: Boolean(r.available),
            });
          }
        }
      }
    }

    const currentStoreAvailByVariant = new Map<string, boolean>();
    const variantsConfiguredAnywhere = new Set<string>();
    for (const sv of storeAvailabilityRows) {
      variantsConfiguredAnywhere.add(sv.variant_id);
      if (sv.store_id === storeId) {
        currentStoreAvailByVariant.set(sv.variant_id, sv.available);
      }
    }

    const isVariantAvailableInStore = (variantId: string): boolean => {
      if (currentStoreAvailByVariant.has(variantId)) {
        return currentStoreAvailByVariant.get(variantId) === true;
      }
      if (variantsConfiguredAnywhere.has(variantId)) {
        return false;
      }
      return true;
    };

    // Buscar opções de complementos (se alguma opção enviar UUID ou para validação de ativos)
    const modOptionUuids = new Set<string>();
    for (const item of items) {
      for (const mod of item.modifiers ?? []) {
        const modCode =
          normCode(mod.externalModifierOptionId) ?? normCode(mod.sku) ?? normCode(mod.externalCode);
        if (modCode && UUID_REGEX.test(modCode)) {
          modOptionUuids.add(modCode);
        }
      }
    }
    const modOptionsById = new Map<string, ModifierOptionRow>();
    if (modOptionUuids.size > 0) {
      const { data: modOptsRaw } = await this.db
        .from('catalog_modifier_options')
        .select('id,group_id,name,active')
        .eq('tenant_id', tenantId)
        .in('id', Array.from(modOptionUuids));
      for (const opt of modOptsRaw ?? []) {
        modOptionsById.set(String(opt.id), opt as ModifierOptionRow);
      }
    }

    const productGroupIdsByProduct = new Map<string, Set<string>>();

    const newAutoMappingsToPersist: Array<{
      externalProductId: string;
      externalProductName: string;
      externalVariantId: string | null;
      externalVariantName: string | null;
      productId: string;
      variantId: string;
    }> = [];

    let hasUnmappedItems = false;
    let hasUnmappedModifiers = false;
    const resolvedItems: ResolvedOrderItem[] = [];

    for (const item of items) {
      const rawExternalProduct =
        normCode(item.externalProductId) ??
        normCode(item.appItemId) ??
        normCode(item.externalCode) ??
        normCode(item.app_item_id) ??
        normCode(item.app_spu_id) ??
        normCode(item.itemId) ??
        normCode(item.item_id) ??
        normCode(item.sku) ??
        normCode(item.externalVariantId) ??
        '';

      const productCode =
        normCode(item.externalProductId) ??
        normCode(item.appItemId) ??
        normCode(item.externalCode) ??
        normCode(item.app_spu_id) ??
        normCode(item.app_item_id) ??
        normCode(item.itemId) ??
        normCode(item.item_id);

      const variantCode =
        normCode(item.externalVariantId) ??
        normCode(item.sku) ??
        normCode(item.app_sku_id) ??
        normCode(item.sku_id);

      const candidateProductCodes = Array.from(
        new Set(
          [
            productCode,
            normCode(item.appItemId),
            normCode(item.app_item_id),
            normCode(item.app_spu_id),
            normCode(item.externalProductId),
            normCode(item.externalCode),
            normCode(item.itemId),
            normCode(item.item_id),
            normCode(item.sku),
            rawExternalProduct || null,
          ].filter((v): v is string => Boolean(v)),
        ),
      );
      const candidateVariantCodes = Array.from(
        new Set(
          [
            variantCode,
            normCode(item.sku),
            normCode(item.app_sku_id),
            normCode(item.sku_id),
          ].filter((v): v is string => Boolean(v)),
        ),
      );

      let matchedProductId: string | null = null;
      let matchedVariantId: string | null = null;
      let matchedProductName: string = item.name;
      let matchedVariantName: string = item.variantName ?? 'Padrão';
      let resolutionSource: ResolvedOrderItem['resolutionSource'] = 'unresolved';
      let resolutionReason: ResolutionReason | null = null;

      // 1. Associação explícita previamente válida (suporta app_item_id, item_id, app_spu_id e sku)
      let explicitMap: any = null;
      for (const pCand of candidateProductCodes) {
        for (const vCand of candidateVariantCodes) {
          const hit = productMaps.get(`${pCand}::${vCand}`);
          if (hit) {
            explicitMap = hit;
            break;
          }
        }
        if (explicitMap) break;
      }
      if (!explicitMap) {
        for (const pCand of candidateProductCodes) {
          const hit = productMaps.get(`${pCand}::`);
          if (hit) {
            explicitMap = hit;
            break;
          }
        }
      }

      if (explicitMap) {
        const expProdId = String(explicitMap.product_id);
        const expVarId = String(explicitMap.variant_id);
        const prodStatus = productById.get(expProdId)?.status ?? explicitMap.catalog_products?.status;
        const varActive =
          variantById.get(expVarId)?.active ?? explicitMap.catalog_variants?.active;

        const productActive = prodStatus === undefined || prodStatus === 'active';
        const variantActive = varActive === undefined || varActive === true;
        const availableInStore = isVariantAvailableInStore(expVarId);

        if (!productActive || !variantActive) {
          resolutionReason = 'inactive_product';
        } else if (!availableInStore) {
          resolutionReason = 'unavailable_in_store';
        } else {
          matchedProductId = expProdId;
          matchedVariantId = expVarId;
          matchedProductName =
            productById.get(expProdId)?.name ??
            explicitMap.catalog_products?.name ??
            explicitMap.products?.name ??
            item.name;
          matchedVariantName =
            variantById.get(expVarId)?.name ??
            explicitMap.catalog_variants?.name ??
            explicitMap.product_variants?.name ??
            item.variantName ??
            'Padrão';
          resolutionSource = 'explicit_mapping';
        }
      }

      // 2. Correspondência automática determinística por código exato (SKU da variação / internal_code do produto)
      if (!matchedProductId && resolutionReason === null) {
        let auto = this.matchCatalogByExactCode({
          productCode,
          variantCode,
          catalogProducts,
          catalogVariants,
          productById,
          variantsByProductId,
          isVariantAvailableInStore,
        });

        if (!auto.matched && auto.reason === 'code_not_found') {
          for (const altProdCode of candidateProductCodes) {
            if (altProdCode === productCode) continue;
            const retryAuto = this.matchCatalogByExactCode({
              productCode: altProdCode,
              variantCode,
              catalogProducts,
              catalogVariants,
              productById,
              variantsByProductId,
              isVariantAvailableInStore,
            });
            auto = retryAuto;
            if (retryAuto.matched || retryAuto.reason !== 'code_not_found') {
              break;
            }
          }
        }

        if (auto.matched) {
          matchedProductId = auto.matched.product.id;
          matchedVariantId = auto.matched.variant.id;
          matchedProductName = auto.matched.product.name;
          matchedVariantName = auto.matched.variant.name;
          resolutionSource = auto.source;

          if (persistAutoMappings && rawExternalProduct) {
            const cacheKey = `${rawExternalProduct}::${variantCode ?? ''}`;
            if (!productMaps.has(cacheKey)) {
              const syntheticRow = {
                external_product_id: rawExternalProduct,
                external_variant_id: variantCode ?? null,
                product_id: matchedProductId,
                variant_id: matchedVariantId,
                catalog_products: { name: matchedProductName, status: auto.matched.product.status },
                catalog_variants: {
                  name: matchedVariantName,
                  sku: auto.matched.variant.sku,
                  active: auto.matched.variant.active,
                },
              };
              productMaps.set(cacheKey, syntheticRow);
              newAutoMappingsToPersist.push({
                externalProductId: rawExternalProduct,
                externalProductName: item.name,
                externalVariantId: variantCode ?? null,
                externalVariantName: item.variantName ?? matchedVariantName,
                productId: matchedProductId,
                variantId: matchedVariantId,
              });
            }
          }
        } else {
          resolutionReason = auto.reason;
        }
      }

      const isItemUnmapped = !matchedProductId || !matchedVariantId;
      if (isItemUnmapped) {
        hasUnmappedItems = true;
      }

      // 3. Resolver complementos com segurança
      const rawModifiers = item.modifiers ?? [];
      let allowedProductGroupIds: Set<string> | null = null;
      if (
        matchedProductId &&
        rawModifiers.some((mod) => {
          const code =
            normCode(mod.externalModifierOptionId) ??
            normCode(mod.sku) ??
            normCode(mod.externalCode);
          return Boolean(code && UUID_REGEX.test(code));
        })
      ) {
        if (!productGroupIdsByProduct.has(matchedProductId)) {
          const { data: pgRows } = await this.db
            .from('catalog_product_groups')
            .select('group_id')
            .eq('tenant_id', tenantId)
            .eq('product_id', matchedProductId);
          productGroupIdsByProduct.set(
            matchedProductId,
            new Set((pgRows ?? []).map((r: any) => String(r.group_id))),
          );
        }
        allowedProductGroupIds = productGroupIdsByProduct.get(matchedProductId) ?? null;
      }

      const resolvedModifiers: ResolvedOrderModifier[] = rawModifiers.map((mod) => {
        const modCode =
          normCode(mod.externalModifierOptionId) ??
          normCode(mod.sku) ??
          normCode(mod.externalCode);

        let optionId: string | null = null;
        let modName = mod.name;

        if (modCode) {
          const modMap =
            modifierMaps.get(`${rawExternalProduct}::${modCode}`) ??
            globalModifierMaps.get(modCode) ??
            null;
          if (modMap && modMap.modifier_option_id) {
            const optActive = modMap.catalog_modifier_options?.active;
            if (optActive === undefined || optActive === true) {
              optionId = String(modMap.modifier_option_id);
              modName = modMap.catalog_modifier_options?.name ?? mod.name;
            }
          } else if (UUID_REGEX.test(modCode)) {
            const directOpt = modOptionsById.get(modCode);
            if (
              directOpt &&
              directOpt.active !== false &&
              (!allowedProductGroupIds || allowedProductGroupIds.has(String(directOpt.group_id)))
            ) {
              optionId = directOpt.id;
              modName = directOpt.name;
            }
          }
        }

        const modUnmapped = optionId === null;
        if (modUnmapped) {
          hasUnmappedModifiers = true;
        }

        return {
          externalModifierOptionId: modCode,
          optionId,
          name: modName,
          quantity: Number(mod.quantity ?? 1),
          unitPriceCents: Number(mod.unitPriceCents ?? 0),
          isUnmapped: modUnmapped,
        };
      });

      const qty = Number(item.quantity ?? 1);
      const unitPriceCents = Number(item.unitPriceCents ?? 0);
      const totalCents = Number(item.totalCents ?? qty * unitPriceCents);

      resolvedItems.push({
        externalProductId: rawExternalProduct,
        productId: matchedProductId,
        variantId: matchedVariantId,
        productName: matchedProductName,
        variantName: matchedVariantName,
        quantity: qty,
        unitPriceCents,
        totalCents,
        notes: item.notes ?? null,
        isUnmapped: isItemUnmapped,
        resolutionSource,
        resolutionReason,
        modifiers: resolvedModifiers,
      });
    }

    if (persistAutoMappings && newAutoMappingsToPersist.length > 0) {
      await this.persistAutomaticMappings(tenantId, storeId, provider, newAutoMappingsToPersist);
    }

    return {
      hasUnmappedItems,
      hasUnmappedModifiers,
      items: resolvedItems,
    };
  }

  private matchCatalogByExactCode(params: {
    productCode: string | null;
    variantCode: string | null;
    catalogProducts: CatalogProductRow[];
    catalogVariants: CatalogVariantRow[];
    productById: Map<string, CatalogProductRow>;
    variantsByProductId: Map<string, CatalogVariantRow[]>;
    isVariantAvailableInStore: (variantId: string) => boolean;
  }):
    | {
      matched: { product: CatalogProductRow; variant: CatalogVariantRow };
      source: 'auto_variant_sku' | 'auto_product_code';
    }
    | { matched: null; reason: ResolutionReason } {
    const {
      productCode,
      variantCode,
      catalogProducts,
      catalogVariants,
      productById,
      variantsByProductId,
      isVariantAvailableInStore,
    } = params;

    if (!productCode && !variantCode) {
      return { matched: null, reason: 'missing_code' };
    }

    const activeProducts = catalogProducts.filter((p) => p.status === 'active');
    const isVariantEligible = (v: CatalogVariantRow): boolean => {
      const p = productById.get(String(v.product_id));
      return Boolean(
        p &&
        p.status === 'active' &&
        v.active === true &&
        isVariantAvailableInStore(String(v.id)),
      );
    };

    // Sub-regra 2a: quando um código explícito de variação/SKU é transmitido
    if (variantCode) {
      const exactVarMatches = catalogVariants.filter(
        (v) => v.sku?.trim() === variantCode && isVariantEligible(v),
      );
      const caseInsensitiveVarMatches =
        exactVarMatches.length > 0
          ? exactVarMatches
          : catalogVariants.filter(
            (v) =>
              v.sku?.trim().toLowerCase() === variantCode.toLowerCase() && isVariantEligible(v),
          );

      if (caseInsensitiveVarMatches.length > 1) {
        return { matched: null, reason: 'duplicate_code' };
      }

      if (caseInsensitiveVarMatches.length === 1) {
        const chosenVariant = caseInsensitiveVarMatches[0]!;
        const parentProduct = productById.get(String(chosenVariant.product_id))!;

        // Se productCode também foi informado e corresponder a OUTRO produto por internal_code, rejeitar conflito
        if (productCode && productCode !== variantCode) {
          const conflictingProd = activeProducts.find(
            (p) =>
              p.id !== parentProduct.id &&
              p.internal_code?.trim().toLowerCase() === productCode.toLowerCase(),
          );
          if (conflictingProd) {
            return { matched: null, reason: 'duplicate_code' };
          }
        }

        return {
          matched: { product: parentProduct, variant: chosenVariant },
          source: 'auto_variant_sku',
        };
      }

      // Verificar se o variantCode existe em variação/produto inativo ou indisponível
      const anyInactiveVar = catalogVariants.find(
        (v) => v.sku?.trim().toLowerCase() === variantCode.toLowerCase(),
      );
      if (anyInactiveVar) {
        const parent = productById.get(String(anyInactiveVar.product_id));
        if (!parent || parent.status !== 'active' || anyInactiveVar.active !== true) {
          return { matched: null, reason: 'inactive_product' };
        }
        return { matched: null, reason: 'unavailable_in_store' };
      }

      // Se não houve match por variantCode, não escolher aleatoriamente por productCode se o variantCode foi enviado e não bateu
      return { matched: null, reason: 'code_not_found' };
    }

    // Sub-regra 2b: somente `productCode` disponível
    const code = productCode!;
    const codeLower = code.toLowerCase();

    // Tenta primeiro por SKU exato de variação (muito comum em marketplaces quando o SKU vai em `app_item_id`)
    const exactSkuVariants = catalogVariants.filter(
      (v) => v.sku?.trim() === code && isVariantEligible(v),
    );
    const skuVariants =
      exactSkuVariants.length > 0
        ? exactSkuVariants
        : catalogVariants.filter(
          (v) => v.sku?.trim().toLowerCase() === codeLower && isVariantEligible(v),
        );

    // Também verifica produtos cujo `internal_code` bate exatamente
    const exactCodeProducts = activeProducts.filter((p) => p.internal_code?.trim() === code);
    const codeProducts =
      exactCodeProducts.length > 0
        ? exactCodeProducts
        : activeProducts.filter((p) => p.internal_code?.trim().toLowerCase() === codeLower);

    // Se há mais de 1 variação ativa com esse mesmo SKU, código duplicado -> rejeita
    if (skuVariants.length > 1) {
      return { matched: null, reason: 'duplicate_code' };
    }

    // Se encontrou exatamente 1 variação com SKU = code:
    // verifica se NÃO há outro produto diferente colidindo pelo mesmo código em `internal_code`
    if (skuVariants.length === 1) {
      const v = skuVariants[0]!;
      const parent = productById.get(String(v.product_id))!;
      const collidingOtherProduct = codeProducts.some((p) => p.id !== parent.id);
      if (collidingOtherProduct) {
        return { matched: null, reason: 'duplicate_code' };
      }
      return {
        matched: { product: parent, variant: v },
        source: 'auto_variant_sku',
      };
    }

    // Caso contrário, analisa apenas matches em `catalog_products.internal_code`
    if (codeProducts.length > 1) {
      return { matched: null, reason: 'duplicate_code' };
    }

    if (codeProducts.length === 1) {
      const p = codeProducts[0]!;
      const allProductVariants = (variantsByProductId.get(String(p.id)) ?? []).filter(
        (v) => v.active === true,
      );
      if (allProductVariants.length > 1) {
        // Produto com múltiplos tamanhos/variações (ex: 330ml, 440ml, 550ml, 770ml):
        // Nunca escolher arbitrariamente a primeira variação!
        return { matched: null, reason: 'ambiguous_multiple_variants' };
      }
      if (allProductVariants.length === 0) {
        return { matched: null, reason: 'inactive_product' };
      }
      const singleVariant = allProductVariants[0]!;
      if (!isVariantAvailableInStore(String(singleVariant.id))) {
        return { matched: null, reason: 'unavailable_in_store' };
      }
      return {
        matched: { product: p, variant: singleVariant },
        source: 'auto_product_code',
      };
    }

    // Nenhum ativo encontrou: distinguir produto/variação inativo/indisponível de inexistente
    const inactiveVar = catalogVariants.find((v) => v.sku?.trim().toLowerCase() === codeLower);
    if (inactiveVar) {
      const parent = productById.get(String(inactiveVar.product_id));
      if (!parent || parent.status !== 'active' || inactiveVar.active !== true) {
        return { matched: null, reason: 'inactive_product' };
      }
      return { matched: null, reason: 'unavailable_in_store' };
    }

    const inactiveProd = catalogProducts.find(
      (p) => p.internal_code?.trim().toLowerCase() === codeLower,
    );
    if (inactiveProd) {
      return { matched: null, reason: 'inactive_product' };
    }

    return { matched: null, reason: 'code_not_found' };
  }

  private async persistAutomaticMappings(
    tenantId: string,
    storeId: string,
    provider: IntegrationProvider,
    items: Array<{
      externalProductId: string;
      externalProductName: string;
      externalVariantId: string | null;
      externalVariantName: string | null;
      productId: string;
      variantId: string;
    }>,
  ): Promise<void> {
    for (const item of items) {
      try {
        let existingQuery = this.db
          .from('integration_product_mappings')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('provider', provider)
          .eq('external_product_id', item.externalProductId)
          .is('modifier_option_id', null);

        existingQuery = item.externalVariantId
          ? existingQuery.eq('external_variant_id', item.externalVariantId)
          : existingQuery.is('external_variant_id', null);

        const existingRes = await existingQuery.maybeSingle();
        if (existingRes?.data?.id) continue;

        await this.db.from('integration_product_mappings').insert({
          tenant_id: tenantId,
          store_id: storeId,
          provider,
          external_product_id: item.externalProductId,
          external_product_name: item.externalProductName,
          external_variant_id: item.externalVariantId,
          external_variant_name: item.externalVariantName,
          product_id: item.productId,
          variant_id: item.variantId,
          modifier_option_id: null,
          active: true,
        });
      } catch {
        // Persistência é otimização para rastreabilidade/cache; nunca interrompe importação
      }
    }
  }
}
