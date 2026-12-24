import {
  MENU_IMPORT_MAX_COMBOS,
  MENU_IMPORT_MAX_COMBO_GROUPS,
  MENU_IMPORT_MAX_COMBO_ITEMS_PER_GROUP,
  MENU_IMPORT_MAX_PIZZAS,
  MENU_IMPORT_MAX_PIZZA_FLAVORS,
  MENU_IMPORT_MAX_PIZZA_SIZES,
  normalizeMenuImportText,
  parseMenuImportAvailability,
  parseMenuImportPriceToCents,
  type MenuImportComboItemDraft,
  type MenuImportComboPricingMode,
  type MenuImportDuplicateInfo,
  type MenuImportPizzaDivision,
  type MenuImportPizzaPricingPolicy,
  type MenuImportPreviewCombo,
  type MenuImportPreviewPizza,
  type MenuImportPreviewRow,
  type MenuImportStructuredIssue,
} from '@saas/contracts';

export interface StructuredCatalogLookup {
  categoryByNormName: Map<string, { id: string; name: string }>;
  productByCatAndName: Map<string, { id: string; name: string; kind?: string }>;
  productByNormName: Map<string, { id: string; name: string; kind?: string }>;
  defaultVariantByProductId: Map<string, { id: string; name: string }>;
  variantByProductAndName: Map<string, { id: string; name: string }>;
  flavorByNormName: Map<string, { id: string; name: string }>;
}

export interface TabularRow {
  rowNumber: number;
  values: string[];
}

function buildHeaderIndex(headers: string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, i) => {
    const norm = normalizeMenuImportText(h);
    if (norm && !map.has(norm)) map.set(norm, i);
  });
  return map;
}

function findColumn(headerIdx: Map<string, number>, aliases: string[]): number | undefined {
  for (const alias of aliases) {
    if (headerIdx.has(alias)) return headerIdx.get(alias);
  }
  for (const alias of aliases) {
    for (const [norm, idx] of headerIdx.entries()) {
      if (alias.length >= 4 && norm.includes(alias)) return idx;
    }
  }
  return undefined;
}

/**
 * Detecta se um CSV enviado diretamente está no formato estruturado de Pizzas.
 */
export function isPizzaTableHeaders(headers: string[]): boolean {
  const idx = buildHeaderIndex(headers);
  const hasFlavor = findColumn(idx, ['sabor', 'sabores', 'flavor']) !== undefined;
  const hasPizzaOrDivisions =
    findColumn(idx, ['pizza', 'nome da pizza']) !== undefined ||
    findColumn(idx, ['divisoes', 'divisao', 'fracoes', 'sabores por pizza', 'cobranca']) !== undefined;
  const hasSize = findColumn(idx, ['tamanho', 'size']) !== undefined;
  return hasFlavor && hasPizzaOrDivisions && hasSize;
}

/**
 * Detecta se um CSV enviado diretamente está no formato estruturado de Combos.
 */
export function isComboTableHeaders(headers: string[]): boolean {
  const idx = buildHeaderIndex(headers);
  const hasCombo = findColumn(idx, ['combo', 'nome do combo']) !== undefined;
  const hasStep = findColumn(idx, ['etapa', 'grupo', 'secao do combo', 'passo']) !== undefined;
  const hasItem = findColumn(idx, ['produto', 'item', 'componente']) !== undefined;
  return hasCombo && hasStep && hasItem;
}

export function parsePizzaPricingPolicy(raw: string): MenuImportPizzaPricingPolicy {
  const norm = normalizeMenuImportText(raw);
  if (
    norm.includes('media') ||
    norm.includes('proporcional') ||
    norm === 'proportional'
  ) {
    return 'proportional';
  }
  return 'highest';
}

export function parsePizzaDivisions(raw: string): MenuImportPizzaDivision[] {
  const trimmed = raw.trim();
  if (!trimmed) return [1, 2];
  const nums = new Set<MenuImportPizzaDivision>();
  const matches = trimmed.match(/[1-4]/g) ?? [];
  for (const m of matches) {
    const n = Number(m);
    if (n === 1 || n === 2 || n === 3 || n === 4) {
      nums.add(n);
    }
  }
  if (nums.size === 0) return [1, 2];
  return [...nums].sort((a, b) => a - b);
}

export function parseComboPricingMode(raw: string): MenuImportComboPricingMode {
  const norm = normalizeMenuImportText(raw);
  if (norm === 'fixed_plus_surcharges' || norm.includes('acrescimo') || norm.includes('adicional')) {
    return 'fixed_plus_surcharges';
  }
  if (norm === 'sum_discount_percent' || norm.includes('%') || norm.includes('percent')) {
    return 'sum_discount_percent';
  }
  if (norm === 'sum_discount_fixed' || norm.includes('desconto') || norm.includes('soma')) {
    return 'sum_discount_fixed';
  }
  return 'fixed';
}

export function parsePizzasTable(
  headers: string[],
  rows: TabularRow[],
  snapshot: StructuredCatalogLookup,
): { pizzas: MenuImportPreviewPizza[]; newCategories: string[] } {
  const headerIdx = buildHeaderIndex(headers);
  const colCategory = findColumn(headerIdx, ['categoria', 'category', 'secao']);
  const colPizza = findColumn(headerIdx, ['pizza', 'nome da pizza', 'produto', 'nome']);
  const colPolicy = findColumn(headerIdx, ['cobranca', 'regra de cobranca', 'regra', 'politica']);
  const colSize = findColumn(headerIdx, ['tamanho', 'size']);
  const colSlices = findColumn(headerIdx, ['fatias', 'pedacos', 'slices']);
  const colDiameter = findColumn(headerIdx, ['diametro', 'cm', 'diameter']);
  const colDivisions = findColumn(headerIdx, ['divisoes', 'divisao', 'fracoes', 'max sabores']);
  const colFlavor = findColumn(headerIdx, ['sabor', 'sabores', 'flavor']);
  const colFlavorDesc = findColumn(headerIdx, ['descricao do sabor', 'ingredientes', 'descricao', 'description']);
  const colPrice = findColumn(headerIdx, ['preco', 'valor', 'price']);
  const colAvailable = findColumn(headerIdx, ['disponivel', 'ativo', 'status', 'available']);

  if (colFlavor === undefined || colSize === undefined) {
    return { pizzas: [], newCategories: [] };
  }

  interface PizzaAccum {
    category: string;
    name: string;
    pricingPolicy: MenuImportPizzaPricingPolicy;
    available: boolean;
    sizes: Map<
      string,
      {
        name: string;
        slices: number | null;
        diameterCm: number | null;
        divisions: MenuImportPizzaDivision[];
      }
    >;
    flavors: Map<
      string,
      {
        name: string;
        description: string | null;
        pricesBySize: Record<string, number | null>;
      }
    >;
    warnings: string[];
    errors: MenuImportStructuredIssue[];
  }

  const grouped = new Map<string, PizzaAccum>();

  for (const row of rows) {
    const category = ((colCategory !== undefined ? row.values[colCategory] : '') || 'Pizzas').trim();
    const pizzaName = ((colPizza !== undefined ? row.values[colPizza] : '') || category || 'Pizza').trim();
    const sizeName = (row.values[colSize] ?? '').trim();
    const flavorName = (row.values[colFlavor] ?? '').trim();

    if (!sizeName && !flavorName) continue;

    const pizzaKey = `${normalizeMenuImportText(category)}::${normalizeMenuImportText(pizzaName)}`;
    let acc = grouped.get(pizzaKey);
    if (!acc) {
      if (grouped.size >= MENU_IMPORT_MAX_PIZZAS) continue;
      const policyRaw = colPolicy !== undefined ? (row.values[colPolicy] ?? '') : '';
      const availRaw = colAvailable !== undefined ? (row.values[colAvailable] ?? '') : '';
      acc = {
        category: category.slice(0, 120),
        name: pizzaName.slice(0, 120),
        pricingPolicy: parsePizzaPricingPolicy(policyRaw),
        available: parseMenuImportAvailability(availRaw).value,
        sizes: new Map(),
        flavors: new Map(),
        warnings: [],
        errors: [],
      };
      grouped.set(pizzaKey, acc);
    }

    if (sizeName) {
      const sizeKey = normalizeMenuImportText(sizeName);
      if (!acc.sizes.has(sizeKey) && acc.sizes.size < MENU_IMPORT_MAX_PIZZA_SIZES) {
        const slicesRaw = colSlices !== undefined ? Number(row.values[colSlices] ?? '') : NaN;
        const diamRaw = colDiameter !== undefined ? Number(row.values[colDiameter] ?? '') : NaN;
        const divRaw = colDivisions !== undefined ? (row.values[colDivisions] ?? '') : '';
        acc.sizes.set(sizeKey, {
          name: sizeName.slice(0, 80),
          slices: Number.isFinite(slicesRaw) && slicesRaw >= 1 && slicesRaw <= 48 ? Math.trunc(slicesRaw) : null,
          diameterCm: Number.isFinite(diamRaw) && diamRaw >= 1 && diamRaw <= 120 ? Math.trunc(diamRaw) : null,
          divisions: parsePizzaDivisions(divRaw),
        });
      }
    }

    if (flavorName) {
      const flavorKey = normalizeMenuImportText(flavorName);
      let flavorEntry = acc.flavors.get(flavorKey);
      if (!flavorEntry && acc.flavors.size < MENU_IMPORT_MAX_PIZZA_FLAVORS) {
        const descRaw = colFlavorDesc !== undefined ? (row.values[colFlavorDesc] ?? '').trim() : '';
        flavorEntry = {
          name: flavorName.slice(0, 120),
          description: descRaw ? descRaw.slice(0, 400) : null,
          pricesBySize: {},
        };
        acc.flavors.set(flavorKey, flavorEntry);
      }

      if (flavorEntry && sizeName) {
        const sizeObj = acc.sizes.get(normalizeMenuImportText(sizeName));
        const canonicalSizeName = sizeObj?.name ?? sizeName.slice(0, 80);
        const priceRaw = colPrice !== undefined ? (row.values[colPrice] ?? '').trim() : '';
        const parsedPrice = priceRaw ? parseMenuImportPriceToCents(priceRaw) : null;
        if (priceRaw && parsedPrice === null) {
          acc.errors.push({
            field: `flavor:${flavorEntry.name}:${canonicalSizeName}`,
            message: `Preço inválido para "${flavorEntry.name}" (${canonicalSizeName}). Use um valor como 49,90.`,
          });
        }
        flavorEntry.pricesBySize[canonicalSizeName] = parsedPrice;
      }
    }
  }

  const newCategoriesMap = new Map<string, string>();
  const pizzas: MenuImportPreviewPizza[] = [];
  let seq = 1;

  for (const acc of grouped.values()) {
    const sizes = [...acc.sizes.values()];
    const flavors = [...acc.flavors.values()].map((f) => {
      const existing = snapshot.flavorByNormName.get(normalizeMenuImportText(f.name));
      // Garante chave explícita para todos os tamanhos da pizza
      const normalizedPrices: Record<string, number | null> = {};
      for (const sz of sizes) {
        normalizedPrices[sz.name] = f.pricesBySize[sz.name] ?? null;
      }
      return {
        name: f.name,
        description: f.description,
        pricesBySize: normalizedPrices,
        existingFlavorId: existing?.id ?? null,
        willReuseFlavor: Boolean(existing),
      };
    });

    const errors = [...acc.errors];
    const warnings = [...acc.warnings];

    if (acc.category.length < 2) {
      errors.push({ field: 'category', message: 'Informe a categoria da pizza.' });
    }
    if (acc.name.length < 2) {
      errors.push({ field: 'name', message: 'Informe o nome da pizza.' });
    }
    if (sizes.length === 0) {
      errors.push({ field: 'sizes', message: 'Adicione pelo menos um tamanho para esta pizza.' });
    }
    if (flavors.length === 0) {
      errors.push({ field: 'flavors', message: 'Adicione pelo menos um sabor para esta pizza.' });
    }
    for (const sz of sizes) {
      const hasAnyPrice = flavors.some((f) => typeof f.pricesBySize[sz.name] === 'number');
      if (!hasAnyPrice) {
        errors.push({
          field: `size:${sz.name}`,
          message: `Informe o preço de pelo menos um sabor no tamanho "${sz.name}".`,
        });
      }
    }

    const catNorm = normalizeMenuImportText(acc.category);
    const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
    if (willCreateCategory && acc.category.length >= 2 && !newCategoriesMap.has(catNorm)) {
      newCategoriesMap.set(catNorm, acc.category);
    }

    const catNameKey = `${catNorm}::${normalizeMenuImportText(acc.name)}`;
    let duplicate: MenuImportDuplicateInfo | null = null;
    if (snapshot.productByCatAndName.has(catNameKey)) {
      const existing = snapshot.productByCatAndName.get(catNameKey)!;
      duplicate = {
        reason: 'existing_name_in_category',
        message: `Já existe uma pizza ou item "${existing.name}" nesta categoria.`,
        existingProductId: existing.id,
        existingProductName: existing.name,
      };
    }

    const status = errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready';
    pizzas.push({
      id: `pizza-${seq++}`,
      category: acc.category,
      name: acc.name,
      description: null,
      available: acc.available,
      pricingPolicy: acc.pricingPolicy,
      sizes,
      flavors,
      status,
      errors,
      warnings,
      duplicate,
      willCreateCategory,
    });
  }

  return { pizzas, newCategories: [...newCategoriesMap.values()] };
}

export function resolveComboComponent(
  productName: string,
  variantName: string | null | undefined,
  snapshot: StructuredCatalogLookup,
  importedSimpleKeys: Set<string>,
  importedPizzaNames: Set<string>,
): Pick<
  MenuImportComboItemDraft,
  'componentKind' | 'resolvedProductId' | 'resolvedVariantId' | 'resolutionStatus'
> {
  const normProd = normalizeMenuImportText(productName);
  const normVar = variantName ? normalizeMenuImportText(variantName) : '';

  // 1. Verifica se referencia uma pizza (na importação ou no catálogo)
  if (importedPizzaNames.has(normProd)) {
    return {
      componentKind: 'pizza',
      resolvedProductId: null,
      resolvedVariantId: null,
      resolutionStatus: 'unsupported_pizza',
    };
  }
  const existing = snapshot.productByNormName.get(normProd);
  if (existing && existing.kind === 'pizza') {
    return {
      componentKind: 'pizza',
      resolvedProductId: existing.id,
      resolvedVariantId: null,
      resolutionStatus: 'unsupported_pizza',
    };
  }

  // 2. Produto simples sendo importado no mesmo lote
  if (importedSimpleKeys.has(normProd)) {
    return {
      componentKind: 'simple',
      resolvedProductId: null,
      resolvedVariantId: null,
      resolutionStatus: 'matched_import',
    };
  }

  // 3. Produto simples já existente no catálogo da loja
  if (existing && (!existing.kind || existing.kind === 'simple')) {
    const varRec = normVar
      ? snapshot.variantByProductAndName.get(`${existing.id}::${normVar}`) ??
        snapshot.defaultVariantByProductId.get(existing.id)
      : snapshot.defaultVariantByProductId.get(existing.id);

    if (varRec) {
      return {
        componentKind: 'simple',
        resolvedProductId: existing.id,
        resolvedVariantId: varRec.id,
        resolutionStatus: 'matched_catalog',
      };
    }
  }

  return {
    componentKind: 'simple',
    resolvedProductId: null,
    resolvedVariantId: null,
    resolutionStatus: 'not_found',
  };
}

export function parseCombosTable(
  headers: string[],
  rows: TabularRow[],
  snapshot: StructuredCatalogLookup,
  importedSimpleRows: Array<{ name: string; status: string }>,
  importedPizzas: Array<{ name: string }>,
): { combos: MenuImportPreviewCombo[]; newCategories: string[] } {
  const headerIdx = buildHeaderIndex(headers);
  const colCategory = findColumn(headerIdx, ['categoria', 'category']);
  const colCombo = findColumn(headerIdx, ['combo', 'nome do combo']);
  const colPricingMode = findColumn(headerIdx, ['tipo de preco', 'regra de preco', 'precificacao', 'modelo']);
  const colBasePrice = findColumn(headerIdx, ['preco base', 'preco', 'valor', 'price']);
  const colDiscount = findColumn(headerIdx, ['desconto', 'discount']);
  const colStep = findColumn(headerIdx, ['etapa', 'grupo', 'passo', 'group']);
  const colStepKind = findColumn(headerIdx, ['tipo da etapa', 'tipo do grupo', 'tipo']);
  const colMin = findColumn(headerIdx, ['minimo', 'min']);
  const colMax = findColumn(headerIdx, ['maximo', 'max']);
  const colProduct = findColumn(headerIdx, ['produto', 'item', 'componente', 'product']);
  const colVariant = findColumn(headerIdx, ['tamanho', 'variacao', 'variant']);
  const colQty = findColumn(headerIdx, ['quantidade', 'qtd', 'quantity']);
  const colSurcharge = findColumn(headerIdx, ['acrescimo', 'adicional', 'surcharge']);
  const colAvailable = findColumn(headerIdx, ['disponivel', 'ativo', 'status', 'available']);

  if (colCombo === undefined || colStep === undefined || colProduct === undefined) {
    return { combos: [], newCategories: [] };
  }

  const importedSimpleKeys = new Set(
    importedSimpleRows
      .filter((r) => r.status !== 'error' && r.name.trim().length >= 2)
      .map((r) => normalizeMenuImportText(r.name)),
  );
  const importedPizzaNames = new Set(
    importedPizzas.map((p) => normalizeMenuImportText(p.name)),
  );

  interface ComboGroupAccum {
    name: string;
    kind: 'fixed' | 'choice';
    minQuantity: number;
    maxQuantity: number;
    items: MenuImportComboItemDraft[];
  }

  interface ComboAccum {
    category: string;
    name: string;
    pricingMode: MenuImportComboPricingMode;
    basePriceCents: number;
    discountValue: number;
    available: boolean;
    groups: Map<string, ComboGroupAccum>;
    errors: MenuImportStructuredIssue[];
    warnings: string[];
  }

  const grouped = new Map<string, ComboAccum>();

  for (const row of rows) {
    const comboName = (row.values[colCombo] ?? '').trim();
    const stepName = (row.values[colStep] ?? '').trim();
    const productName = (row.values[colProduct] ?? '').trim();
    if (!comboName || !stepName || !productName) continue;

    const category = ((colCategory !== undefined ? row.values[colCategory] : '') || 'Combos').trim();
    const comboKey = `${normalizeMenuImportText(category)}::${normalizeMenuImportText(comboName)}`;

    let acc = grouped.get(comboKey);
    if (!acc) {
      if (grouped.size >= MENU_IMPORT_MAX_COMBOS) continue;
      const pricingMode = parseComboPricingMode(
        colPricingMode !== undefined ? (row.values[colPricingMode] ?? '') : '',
      );
      const basePriceRaw = colBasePrice !== undefined ? (row.values[colBasePrice] ?? '').trim() : '';
      const parsedBase = basePriceRaw ? parseMenuImportPriceToCents(basePriceRaw) : 0;
      const discountRaw = colDiscount !== undefined ? (row.values[colDiscount] ?? '').trim() : '';
      let discountValue = 0;
      if (discountRaw) {
        if (pricingMode === 'sum_discount_percent') {
          const pct = Number(discountRaw.replace('%', '').replace(',', '.').trim());
          discountValue = Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
        } else {
          discountValue = parseMenuImportPriceToCents(discountRaw) ?? 0;
        }
      }
      const availRaw = colAvailable !== undefined ? (row.values[colAvailable] ?? '') : '';

      acc = {
        category: category.slice(0, 120),
        name: comboName.slice(0, 120),
        pricingMode,
        basePriceCents: parsedBase ?? 0,
        discountValue,
        available: parseMenuImportAvailability(availRaw).value,
        groups: new Map(),
        errors: [],
        warnings: [],
      };
      if (basePriceRaw && parsedBase === null) {
        acc.errors.push({
          field: 'basePriceCents',
          message: `Preço base inválido para o combo "${comboName}". Use um valor como 34,90.`,
        });
      }
      grouped.set(comboKey, acc);
    }

    const stepKey = normalizeMenuImportText(stepName);
    let grp = acc.groups.get(stepKey);
    if (!grp) {
      if (acc.groups.size >= MENU_IMPORT_MAX_COMBO_GROUPS) continue;
      const kindRaw = colStepKind !== undefined ? normalizeMenuImportText(row.values[colStepKind] ?? '') : '';
      const kind: 'fixed' | 'choice' =
        kindRaw.includes('escolh') || kindRaw === 'choice' || kindRaw.includes('opc')
          ? 'choice'
          : 'fixed';
      const minRaw = colMin !== undefined ? Number(row.values[colMin] ?? 1) : 1;
      const maxRaw = colMax !== undefined ? Number(row.values[colMax] ?? 1) : 1;
      const minQuantity = Number.isFinite(minRaw) ? Math.max(0, Math.min(20, Math.trunc(minRaw))) : 1;
      const maxQuantity = Number.isFinite(maxRaw)
        ? Math.max(Math.max(1, minQuantity), Math.min(20, Math.trunc(maxRaw)))
        : Math.max(1, minQuantity);

      grp = {
        name: stepName.slice(0, 120),
        kind,
        minQuantity: kind === 'fixed' ? 1 : minQuantity,
        maxQuantity: kind === 'fixed' ? 1 : maxQuantity,
        items: [],
      };
      acc.groups.set(stepKey, grp);
    }

    if (grp.items.length >= MENU_IMPORT_MAX_COMBO_ITEMS_PER_GROUP) continue;

    const variantName =
      colVariant !== undefined && (row.values[colVariant] ?? '').trim()
        ? (row.values[colVariant] ?? '').trim().slice(0, 120)
        : null;
    const qtyRaw = colQty !== undefined ? Number(row.values[colQty] ?? 1) : 1;
    const quantity =
      grp.kind === 'choice'
        ? 1
        : Number.isFinite(qtyRaw)
          ? Math.max(1, Math.min(20, Math.trunc(qtyRaw)))
          : 1;
    const surchargeRaw = colSurcharge !== undefined ? (row.values[colSurcharge] ?? '').trim() : '';
    const surchargeCents = surchargeRaw ? (parseMenuImportPriceToCents(surchargeRaw) ?? 0) : 0;

    const resolved = resolveComboComponent(
      productName,
      variantName,
      snapshot,
      importedSimpleKeys,
      importedPizzaNames,
    );

    grp.items.push({
      productName: productName.slice(0, 120),
      variantName,
      ...resolved,
      quantity,
      surchargeCents: acc.pricingMode === 'fixed' ? 0 : surchargeCents,
      isDefault: grp.items.length === 0,
    });
  }

  const newCategoriesMap = new Map<string, string>();
  const combos: MenuImportPreviewCombo[] = [];
  let seq = 1;

  for (const acc of grouped.values()) {
    const groups = [...acc.groups.values()];
    const errors = [...acc.errors];
    const warnings = [...acc.warnings];
    let hasUnsupportedPizzaComponent = false;

    if (acc.category.length < 2) {
      errors.push({ field: 'category', message: 'Informe a categoria do combo.' });
    }
    if (acc.name.length < 2) {
      errors.push({ field: 'name', message: 'Informe o nome do combo.' });
    }
    if (groups.length === 0) {
      errors.push({ field: 'groups', message: 'Adicione pelo menos uma etapa ao combo.' });
    }

    for (const grp of groups) {
      for (const item of grp.items) {
        if (item.resolutionStatus === 'unsupported_pizza') {
          hasUnsupportedPizzaComponent = true;
          errors.push({
            field: `item:${item.productName}`,
            message: `O item "${item.productName}" é uma pizza. Combos com pizza ainda exigem ajuste manual depois no catálogo.`,
          });
        } else if (item.resolutionStatus === 'not_found') {
          errors.push({
            field: `item:${item.productName}`,
            message: `O produto "${item.productName}" não foi encontrado nesta planilha nem no seu catálogo atual.`,
          });
        }
      }
    }

    if (hasUnsupportedPizzaComponent) {
      warnings.push(
        'Combos que incluem pizzas ainda não são criados automaticamente. Você poderá montar este combo manualmente no catálogo ou aguardar a evolução do motor de combos.',
      );
    }

    const catNorm = normalizeMenuImportText(acc.category);
    const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
    if (willCreateCategory && acc.category.length >= 2 && !newCategoriesMap.has(catNorm)) {
      newCategoriesMap.set(catNorm, acc.category);
    }

    const catNameKey = `${catNorm}::${normalizeMenuImportText(acc.name)}`;
    let duplicate: MenuImportDuplicateInfo | null = null;
    if (snapshot.productByCatAndName.has(catNameKey)) {
      const existing = snapshot.productByCatAndName.get(catNameKey)!;
      duplicate = {
        reason: 'existing_name_in_category',
        message: `Já existe um combo ou produto "${existing.name}" nesta categoria.`,
        existingProductId: existing.id,
        existingProductName: existing.name,
      };
    }

    const status = errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready';
    combos.push({
      id: `combo-${seq++}`,
      category: acc.category,
      name: acc.name,
      description: null,
      available: acc.available,
      pricingMode: acc.pricingMode,
      basePriceCents: acc.basePriceCents,
      discountValue: acc.discountValue,
      groups,
      status,
      errors,
      warnings,
      duplicate,
      willCreateCategory,
      hasUnsupportedPizzaComponent,
    });
  }

  return { combos, newCategories: [...newCategoriesMap.values()] };
}

/**
 * Detecta se a planilha parece ser de uma pizzaria sem usar a estrutura de Pizzas,
 * para alertar o lojista em linguagem amigável antes de criar tudo como produto simples.
 */
export function detectPizzeriaStructuredNotice(
  rows: MenuImportPreviewRow[],
  pizzasCount: number,
): string | undefined {
  if (pizzasCount > 0 || rows.length === 0) return undefined;
  const pizzaLikeCount = rows.filter((r) => {
    const cat = normalizeMenuImportText(r.category);
    const name = normalizeMenuImportText(r.name);
    return cat.includes('pizza') || name.includes('pizza');
  }).length;
  if (pizzaLikeCount === 0) return undefined;
  return 'Notamos itens de pizza na sua lista. Se você vende pizzas com vários sabores (inteira, meio a meio ou até 4 sabores), use a aba "Pizzas" do modelo Excel ou o modelo CSV de Pizzas para que o cliente possa escolher os sabores no cardápio.';
}
