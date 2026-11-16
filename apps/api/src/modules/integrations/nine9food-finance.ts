export type Nine9FoodFinancialSource =
  | 'official_order_api'
  | 'official_financial_api'
  | 'official_statement_import'
  | 'internally_calculated'
  | 'unknown';

export type Nine9FoodFieldPresence =
  | 'present_valid'
  | 'present_zero'
  | 'missing'
  | 'invalid';

export interface Nine9FoodCentsParseResult {
  valueCents: number | null;
  presence: Nine9FoodFieldPresence;
  nativeField: string;
  invalidReason?: string;
}

export interface Nine9FoodFinancialComponentEvidence {
  component: string;
  valueCents: number | null;
  source: Nine9FoodFinancialSource;
  nativeField: string | null;
  presence: Nine9FoodFieldPresence;
  capturedAt: string;
  provider: '99food';
  note?: string;
  invalidReason?: string;
  evidence?: Record<string, unknown> | null;
}

export type Nine9FoodPromotionScope = 'item' | 'delivery' | 'unknown';

export interface Nine9FoodNormalizedPromotion {
  index: number;
  promoType: number | string | null;
  scope: Nine9FoodPromotionScope;
  knownSemantics: boolean;
  scopeEvidence: string;
  promoDiscountCents: number | null;
  promoDiscountPresence: Nine9FoodFieldPresence;
  merchantSubsidyCents: number | null;
  merchantSubsidyPresence: Nine9FoodFieldPresence;
  platformSubsidyCents: number | null;
  platformSubsidySource: Nine9FoodFinancialSource;
  invalidReason?: string;
}

export interface Nine9FoodOrderItemFinancialEvidence {
  index: number;
  itemId: string | null;
  appItemId: string | null;
  skuPriceCents: number | null;
  totalPriceCents: number | null;
  itemRealPriceCents: number | null;
  itemRealPricePresence: Nine9FoodFieldPresence;
  promoTypes: Array<number | string>;
}

export interface Nine9FoodStructuredFinancialBreakdown {
  provider: '99food';
  schemaVersion: 'mvp10.4-v1';
  capturedAt: string;
  externalOrderId: string;
  deliveryOwnership: 'marketplace' | 'merchant' | 'unknown';
  fulfillmentType: 'delivery' | 'pickup';
  collectionResponsibility: 'marketplace' | 'merchant' | 'unknown';
  externalPaymentStatus: 'paid' | 'pending' | 'unknown' | 'refund_pending' | 'refunded' | 'canceled';

  // Componentes oficiais / estruturados (centavos inteiros)
  productsGrossCents: number | null;
  itemsDiscountTotalCents: number | null;
  deliveryDiscountTotalCents: number | null;
  couponDiscountCents: number | null;
  storeChargedDeliveryPriceCents: number | null;
  officialDeliveryPriceCents: number | null;
  serviceFeeCents: number | null;
  platformCommissionCents: number | null;
  logisticsCostCents: number | null;
  refundPriceCents: number | null;
  inSaleRefundToCustomerFeeCents: number | null;
  mealTopUpPriceCents: number | null;

  // Promoções discriminadas sem inferir promo_type desconhecido
  merchantItemDiscountCents: number | null;
  platformItemDiscountCents: number | null;
  merchantDeliverySubsidyCents: number | null;
  platformDeliverySubsidyCents: number | null;
  hasUnknownPromotionSemantics: boolean;
  promotions: Nine9FoodNormalizedPromotion[];
  itemFinancials: Nine9FoodOrderItemFinancialEvidence[];

  // Pagamento do cliente (oficial vs reconstruído) e campos pendentes de extrato
  officialCustomerPaidCents: number | null;
  reconstructedCustomerPayableCents: number | null;
  paymentProcessingFeeCents: null;
  partialNetBeforeProcessingFeeCents: number | null;
  demonstratedPayoutCents: null;
  confirmedPayoutCents: null;
  providerRealPriceCents: number | null;

  // Flags explícitas de integridade financeira
  isOfficialPayoutConfirmed: false;
  isPartialSubtotalOfficialPayout: false;
  missingOfficialComponents: string[];

  components: Record<string, Nine9FoodFinancialComponentEvidence>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Faz parsing estrito de campo monetário em centavos inteiros não-negativos,
 * distinguindo ausência (`missing`), zero legítimo (`present_zero`) e valor inválido (`invalid`).
 */
export function parseOfficialNonNegativeIntCents(
  container: Record<string, unknown> | null | undefined,
  key: string,
  nativeField: string,
): Nine9FoodCentsParseResult {
  if (!container || !(key in container)) {
    return { valueCents: null, presence: 'missing', nativeField };
  }
  const raw = container[key];
  if (raw === undefined || raw === null) {
    return { valueCents: null, presence: 'missing', nativeField };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'non_finite_number' };
    }
    if (!Number.isInteger(raw)) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'non_integer_cents' };
    }
    if (raw < 0) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'negative_amount' };
    }
    if (!Number.isSafeInteger(raw)) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'unsafe_integer' };
    }
    return {
      valueCents: raw,
      presence: raw === 0 ? 'present_zero' : 'present_valid',
      nativeField,
    };
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'empty_string' };
    }
    if (!/^-?\d+$/.test(trimmed)) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'malformed_numeric_string' };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'unsafe_integer' };
    }
    if (parsed < 0) {
      return { valueCents: null, presence: 'invalid', nativeField, invalidReason: 'negative_amount' };
    }
    return {
      valueCents: parsed,
      presence: parsed === 0 ? 'present_zero' : 'present_valid',
      nativeField,
    };
  }

  return {
    valueCents: null,
    presence: 'invalid',
    nativeField,
    invalidReason: `unexpected_type_${typeof raw}`,
  };
}

function readPromoTypeCode(entry: Record<string, unknown>): number | string | null {
  const raw = entry.promo_type ?? entry.promoType;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    return trimmed;
  }
  return null;
}

function collectItemPromoTypes(rawItems: unknown[]): {
  allItemPromoTypes: Set<string>;
  itemFinancials: Nine9FoodOrderItemFinancialEvidence[];
} {
  const allItemPromoTypes = new Set<string>();
  const itemFinancials: Nine9FoodOrderItemFinancialEvidence[] = [];

  rawItems.forEach((rawItem, index) => {
    const item = asRecord(rawItem);
    if (!item) return;

    const itemPromoTypes: Array<number | string> = [];
    const seenForItem = new Set<string>();
    const addPromo = (rec: Record<string, unknown> | null) => {
      if (!rec) return;
      const code = readPromoTypeCode(rec);
      if (code === null) return;
      const key = String(code);
      if (!seenForItem.has(key)) {
        seenForItem.add(key);
        itemPromoTypes.push(code);
      }
      allItemPromoTypes.add(key);
    };

    addPromo(asRecord(item.promotion_detail));
    if (Array.isArray(item.promo_list)) {
      for (const p of item.promo_list) addPromo(asRecord(p));
    }

    const realPriceParsed = parseOfficialNonNegativeIntCents(
      item,
      'real_price',
      'order_items[].real_price',
    );
    const skuPriceParsed = parseOfficialNonNegativeIntCents(
      item,
      'sku_price',
      'order_items[].sku_price',
    );
    const totalPriceParsed = parseOfficialNonNegativeIntCents(
      item,
      'total_price',
      'order_items[].total_price',
    );

    const rawId = item.item_id ?? item.id;
    const rawAppItemId = item.app_item_id ?? item.app_spu_id;

    itemFinancials.push({
      index,
      itemId:
        typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : null,
      appItemId:
        typeof rawAppItemId === 'string' || typeof rawAppItemId === 'number'
          ? String(rawAppItemId)
          : null,
      skuPriceCents: skuPriceParsed.valueCents,
      totalPriceCents: totalPriceParsed.valueCents,
      itemRealPriceCents: realPriceParsed.valueCents,
      itemRealPricePresence: realPriceParsed.presence,
      promoTypes: itemPromoTypes,
    });
  });

  return { allItemPromoTypes, itemFinancials };
}

function classifyPromotionScope(
  promoType: number | string | null,
  itemPromoTypes: Set<string>,
): { scope: Nine9FoodPromotionScope; knownSemantics: boolean; scopeEvidence: string } {
  if (promoType === 2) {
    return { scope: 'item', knownSemantics: true, scopeEvidence: 'known_promo_type_2' };
  }
  if (promoType === 11) {
    return { scope: 'item', knownSemantics: true, scopeEvidence: 'known_promo_type_11' };
  }
  if (promoType === 3) {
    return { scope: 'delivery', knownSemantics: true, scopeEvidence: 'known_promo_type_3' };
  }
  if (promoType === 12) {
    return { scope: 'delivery', knownSemantics: true, scopeEvidence: 'known_promo_type_12' };
  }
  if (promoType !== null && itemPromoTypes.has(String(promoType))) {
    // Mesmo ligado a order_items, código não homologado mantém knownSemantics=false
    return {
      scope: 'unknown',
      knownSemantics: false,
      scopeEvidence: `unknown_promo_type_${String(promoType)}_on_item`,
    };
  }
  return {
    scope: 'unknown',
    knownSemantics: false,
    scopeEvidence:
      promoType !== null ? `unknown_promo_type_${String(promoType)}` : 'missing_promo_type',
  };
}

function makeEvidence(params: {
  component: string;
  valueCents: number | null;
  source: Nine9FoodFinancialSource;
  nativeField: string | null;
  presence: Nine9FoodFieldPresence;
  capturedAt: string;
  note?: string;
  invalidReason?: string;
  evidence?: Record<string, unknown> | null;
}): Nine9FoodFinancialComponentEvidence {
  return {
    component: params.component,
    valueCents: params.valueCents,
    source: params.source,
    nativeField: params.nativeField,
    presence: params.presence,
    capturedAt: params.capturedAt,
    provider: '99food',
    ...(params.note ? { note: params.note } : {}),
    ...(params.invalidReason ? { invalidReason: params.invalidReason } : {}),
    ...(params.evidence !== undefined ? { evidence: params.evidence } : {}),
  };
}

function evidenceFromParsed(
  component: string,
  parsed: Nine9FoodCentsParseResult,
  capturedAt: string,
  note?: string,
  extraEvidence?: Record<string, unknown> | null,
): Nine9FoodFinancialComponentEvidence {
  return makeEvidence({
    component,
    valueCents: parsed.valueCents,
    source: parsed.valueCents !== null ? 'official_order_api' : 'unknown',
    nativeField: parsed.nativeField,
    presence: parsed.presence,
    capturedAt,
    note,
    invalidReason: parsed.invalidReason,
    evidence: extraEvidence,
  });
}

export interface Build99FoodFinancialBreakdownInput {
  order: Record<string, unknown>;
  externalOrderId: string;
  deliveryOwnership: 'marketplace' | 'merchant' | 'unknown';
  fulfillmentType: 'delivery' | 'pickup';
  collectionResponsibility: 'marketplace' | 'merchant' | 'unknown';
  externalPaymentStatus: 'paid' | 'pending' | 'unknown' | 'refund_pending' | 'refunded' | 'canceled';
  itemsFallbackSumCents: number;
  reconstructedCustomerPayableCents: number;
  capturedAt?: string;
}

export function extract99FoodStructuredFinancialBreakdown(
  input: Build99FoodFinancialBreakdownInput,
): Nine9FoodStructuredFinancialBreakdown {
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  const order = input.order;
  const price = asRecord(order.price);
  const otherFees = asRecord(price?.others_fees);
  const rawItems = Array.isArray(order.order_items)
    ? order.order_items
    : Array.isArray(order.items)
      ? order.items
      : [];

  const orderPriceParsed = parseOfficialNonNegativeIntCents(price, 'order_price', 'price.order_price');
  const deliveryPriceParsed = parseOfficialNonNegativeIntCents(
    price,
    'delivery_price',
    'price.delivery_price',
  );
  const storeChargedDeliveryParsed = parseOfficialNonNegativeIntCents(
    price,
    'store_charged_delivery_price',
    'price.store_charged_delivery_price',
  );
  const itemsDiscountParsed = parseOfficialNonNegativeIntCents(
    price,
    'items_discount',
    'price.items_discount',
  );
  const deliveryDiscountParsed = parseOfficialNonNegativeIntCents(
    price,
    'delivery_discount',
    'price.delivery_discount',
  );
  const couponDiscountParsed = parseOfficialNonNegativeIntCents(
    otherFees,
    'coupon_discount',
    'price.others_fees.coupon_discount',
  );
  const serviceFeeParsed = parseOfficialNonNegativeIntCents(
    otherFees,
    'service_price',
    'price.others_fees.service_price',
  );
  const mealTopUpParsed = parseOfficialNonNegativeIntCents(
    otherFees,
    'meal_top_up_price',
    'price.others_fees.meal_top_up_price',
  );
  const commissionParsed = parseOfficialNonNegativeIntCents(
    price,
    'commission_price',
    'price.commission_price',
  );
  const logisticsCostParsed = parseOfficialNonNegativeIntCents(
    order,
    'logistics_cost',
    'data.logistics_cost',
  );
  const realPayPriceParsed = parseOfficialNonNegativeIntCents(
    price,
    'real_pay_price',
    'price.real_pay_price',
  );
  const providerRealPriceParsed = parseOfficialNonNegativeIntCents(
    price,
    'real_price',
    'price.real_price',
  );
  const refundPriceParsed = parseOfficialNonNegativeIntCents(
    price,
    'refund_price',
    'price.refund_price',
  );
  const inSaleRefundParsed = parseOfficialNonNegativeIntCents(
    price,
    'in_sale_refund_to_c_fee',
    'price.in_sale_refund_to_c_fee',
  );

  const { allItemPromoTypes, itemFinancials } = collectItemPromoTypes(rawItems);

  const rawPromotions = Array.isArray(order.promotions) ? order.promotions : null;
  const normalizedPromotions: Nine9FoodNormalizedPromotion[] = [];
  let hasPromoInvalidValues = false;
  let hasUnknownPromotionSemantics = false;

  if (rawPromotions) {
    rawPromotions.forEach((rawPromo, index) => {
      const promoRec = asRecord(rawPromo);
      if (!promoRec) {
        hasPromoInvalidValues = true;
        hasUnknownPromotionSemantics = true;
        normalizedPromotions.push({
          index,
          promoType: null,
          scope: 'unknown',
          knownSemantics: false,
          scopeEvidence: 'invalid_promotion_object',
          promoDiscountCents: null,
          promoDiscountPresence: 'invalid',
          merchantSubsidyCents: null,
          merchantSubsidyPresence: 'invalid',
          platformSubsidyCents: null,
          platformSubsidySource: 'unknown',
          invalidReason: 'promotion_entry_not_object',
        });
        return;
      }

      const promoType = readPromoTypeCode(promoRec);
      const { scope, knownSemantics, scopeEvidence } = classifyPromotionScope(
        promoType,
        allItemPromoTypes,
      );
      if (!knownSemantics || scope === 'unknown') {
        hasUnknownPromotionSemantics = true;
      }

      const promoDiscountParsed = parseOfficialNonNegativeIntCents(
        promoRec,
        'promo_discount',
        'promotions[].promo_discount',
      );
      const shopSubsideParsed = parseOfficialNonNegativeIntCents(
        promoRec,
        'shop_subside_price',
        'promotions[].shop_subside_price',
      );

      let invalidReason =
        shopSubsideParsed.invalidReason ?? promoDiscountParsed.invalidReason ?? undefined;
      if (
        promoDiscountParsed.presence === 'invalid' ||
        shopSubsideParsed.presence === 'invalid' ||
        shopSubsideParsed.valueCents === null
      ) {
        hasPromoInvalidValues = true;
      }

      let platformSubsidyCents: number | null = null;
      let platformSubsidySource: Nine9FoodFinancialSource = 'unknown';
      if (
        promoDiscountParsed.valueCents !== null &&
        shopSubsideParsed.valueCents !== null
      ) {
        if (promoDiscountParsed.valueCents >= shopSubsideParsed.valueCents) {
          platformSubsidyCents =
            promoDiscountParsed.valueCents - shopSubsideParsed.valueCents;
          platformSubsidySource =
            platformSubsidyCents === 0 && promoDiscountParsed.valueCents === 0
              ? 'official_order_api'
              : 'internally_calculated';
        } else {
          hasPromoInvalidValues = true;
          invalidReason = invalidReason ?? 'shop_subside_exceeds_promo_discount';
        }
      }

      normalizedPromotions.push({
        index,
        promoType,
        scope,
        knownSemantics,
        scopeEvidence,
        promoDiscountCents: promoDiscountParsed.valueCents,
        promoDiscountPresence: promoDiscountParsed.presence,
        merchantSubsidyCents: shopSubsideParsed.valueCents,
        merchantSubsidyPresence: shopSubsideParsed.presence,
        platformSubsidyCents,
        platformSubsidySource,
        ...(invalidReason ? { invalidReason } : {}),
      });
    });
  }

  const canSeparatePromotionsByScope =
    rawPromotions !== null &&
    !hasUnknownPromotionSemantics &&
    !hasPromoInvalidValues;

  let merchantItemDiscountCents: number | null = null;
  let platformItemDiscountCents: number | null = null;
  let merchantDeliverySubsidyCents: number | null = null;
  let platformDeliverySubsidyCents: number | null = null;

  if (canSeparatePromotionsByScope) {
    merchantItemDiscountCents = normalizedPromotions
      .filter((p) => p.scope === 'item')
      .reduce((acc, p) => acc + (p.merchantSubsidyCents ?? 0), 0);
    merchantDeliverySubsidyCents = normalizedPromotions
      .filter((p) => p.scope === 'delivery')
      .reduce((acc, p) => acc + (p.merchantSubsidyCents ?? 0), 0);

    const allKnownPlatformComputable = normalizedPromotions.every(
      (p) => p.platformSubsidyCents !== null,
    );
    if (allKnownPlatformComputable) {
      platformItemDiscountCents = normalizedPromotions
        .filter((p) => p.scope === 'item')
        .reduce((acc, p) => acc + (p.platformSubsidyCents ?? 0), 0);
      platformDeliverySubsidyCents = normalizedPromotions
        .filter((p) => p.scope === 'delivery')
        .reduce((acc, p) => acc + (p.platformSubsidyCents ?? 0), 0);
    }
  }

  const productsGrossCents = orderPriceParsed.valueCents;
  const platformCommissionCents = commissionParsed.valueCents;
  const logisticsCostCents = logisticsCostParsed.valueCents;

  // Subtotal parcial antes da taxa de processamento (nunca tratado como repasse oficial)
  const partialNetBeforeProcessingFeeCents =
    productsGrossCents !== null &&
    merchantItemDiscountCents !== null &&
    merchantDeliverySubsidyCents !== null &&
    platformCommissionCents !== null &&
    logisticsCostCents !== null
      ? productsGrossCents -
        merchantItemDiscountCents -
        merchantDeliverySubsidyCents -
        platformCommissionCents -
        logisticsCostCents
      : null;

  const missingOfficialComponents: string[] = [
    'payment_processing_fee',
    'demonstrated_payout',
    'confirmed_payout',
  ];
  if (realPayPriceParsed.valueCents === null) {
    missingOfficialComponents.push('customer_paid_official');
  }
  if (platformCommissionCents === null) {
    missingOfficialComponents.push('platform_commission');
  }
  if (logisticsCostCents === null) {
    missingOfficialComponents.push('logistics_cost');
  }
  if (merchantItemDiscountCents === null || merchantDeliverySubsidyCents === null) {
    missingOfficialComponents.push('promotion_scope_breakdown');
  }

  const components: Record<string, Nine9FoodFinancialComponentEvidence> = {
    products_gross:
      orderPriceParsed.valueCents !== null
        ? evidenceFromParsed('products_gross', orderPriceParsed, capturedAt)
        : makeEvidence({
            component: 'products_gross',
            valueCents: input.itemsFallbackSumCents,
            source: 'internally_calculated',
            nativeField: 'price.order_price',
            presence: orderPriceParsed.presence,
            capturedAt,
            invalidReason: orderPriceParsed.invalidReason,
            note: 'price.order_price indisponível/inválido; fallback calculado pela soma dos itens.',
          }),
    merchant_item_discount: makeEvidence({
      component: 'merchant_item_discount',
      valueCents: merchantItemDiscountCents,
      source: merchantItemDiscountCents !== null ? 'official_order_api' : 'unknown',
      nativeField: 'promotions[].shop_subside_price',
      presence:
        merchantItemDiscountCents !== null
          ? merchantItemDiscountCents === 0
            ? 'present_zero'
            : 'present_valid'
          : hasPromoInvalidValues
            ? 'invalid'
            : 'missing',
      capturedAt,
      evidence: {
        promoTypes: normalizedPromotions
          .filter((p) => p.scope === 'item')
          .map((p) => p.promoType),
        hasUnknownPromotionSemantics,
      },
    }),
    platform_item_discount: makeEvidence({
      component: 'platform_item_discount',
      valueCents: platformItemDiscountCents,
      source:
        platformItemDiscountCents !== null
          ? 'internally_calculated'
          : 'unknown',
      nativeField: 'promotions[].promo_discount,promotions[].shop_subside_price,price.items_discount',
      presence:
        platformItemDiscountCents !== null
          ? platformItemDiscountCents === 0
            ? 'present_zero'
            : 'present_valid'
          : hasPromoInvalidValues
            ? 'invalid'
            : 'missing',
      capturedAt,
      evidence: {
        itemsDiscountCents: itemsDiscountParsed.valueCents,
        promoTypes: normalizedPromotions
          .filter((p) => p.scope === 'item')
          .map((p) => p.promoType),
        hasUnknownPromotionSemantics,
      },
    }),
    merchant_delivery_subsidy: makeEvidence({
      component: 'merchant_delivery_subsidy',
      valueCents: merchantDeliverySubsidyCents,
      source: merchantDeliverySubsidyCents !== null ? 'official_order_api' : 'unknown',
      nativeField: 'promotions[].shop_subside_price',
      presence:
        merchantDeliverySubsidyCents !== null
          ? merchantDeliverySubsidyCents === 0
            ? 'present_zero'
            : 'present_valid'
          : hasPromoInvalidValues
            ? 'invalid'
            : 'missing',
      capturedAt,
      evidence: {
        grossDeliveryOffersCents: canSeparatePromotionsByScope
          ? normalizedPromotions
              .filter((p) => p.scope === 'delivery')
              .reduce((acc, p) => acc + (p.promoDiscountCents ?? 0), 0)
          : null,
        promoTypes: normalizedPromotions
          .filter((p) => p.scope === 'delivery')
          .map((p) => p.promoType),
        hasUnknownPromotionSemantics,
      },
    }),
    platform_delivery_subsidy: makeEvidence({
      component: 'platform_delivery_subsidy',
      valueCents: platformDeliverySubsidyCents,
      source:
        platformDeliverySubsidyCents !== null
          ? 'internally_calculated'
          : 'unknown',
      nativeField: 'promotions[].promo_discount,promotions[].shop_subside_price,price.delivery_discount',
      presence:
        platformDeliverySubsidyCents !== null
          ? platformDeliverySubsidyCents === 0
            ? 'present_zero'
            : 'present_valid'
          : hasPromoInvalidValues
            ? 'invalid'
            : 'missing',
      capturedAt,
      evidence: {
        deliveryDiscountCents: deliveryDiscountParsed.valueCents,
        promoTypes: normalizedPromotions
          .filter((p) => p.scope === 'delivery')
          .map((p) => p.promoType),
        hasUnknownPromotionSemantics,
      },
    }),
    platform_commission: evidenceFromParsed(
      'platform_commission',
      commissionParsed,
      capturedAt,
      commissionParsed.valueCents === null
        ? 'Comissão oficial ausente ou inválida em price.commission_price; nenhuma alíquota fixa aplicada.'
        : undefined,
    ),
    logistics_cost: evidenceFromParsed(
      'logistics_cost',
      logisticsCostParsed,
      capturedAt,
      logisticsCostParsed.valueCents === null
        ? 'Custo logístico oficial ausente ou inválido em data.logistics_cost.'
        : undefined,
      {
        deliveryOwnership: input.deliveryOwnership,
        fulfillmentType: input.fulfillmentType,
      },
    ),
    store_charged_delivery_price: evidenceFromParsed(
      'store_charged_delivery_price',
      storeChargedDeliveryParsed,
      capturedAt,
      'Armazenado de forma neutra sem sobrescrever delivery_fee_cents ou total_cents.',
    ),
    service_fee: evidenceFromParsed(
      'service_fee',
      serviceFeeParsed,
      capturedAt,
      'Taxa de serviço cobrada do cliente pelo aplicativo (não representa comissão do marketplace).',
    ),
    customer_paid_official: evidenceFromParsed(
      'customer_paid_official',
      realPayPriceParsed,
      capturedAt,
      realPayPriceParsed.valueCents === null
        ? 'price.real_pay_price ausente ou inválido; pagamento do cliente não inferido por payment_status.'
        : undefined,
    ),
    reconstructed_customer_payable: makeEvidence({
      component: 'reconstructed_customer_payable',
      valueCents: input.reconstructedCustomerPayableCents,
      source: 'internally_calculated',
      nativeField: null,
      presence:
        input.reconstructedCustomerPayableCents === 0 ? 'present_zero' : 'present_valid',
      capturedAt,
      note: 'Total comercial reconstruído internamente (produtos + entrega - descontos) quando não substituído por extrato oficial.',
    }),
    payment_processing_fee: makeEvidence({
      component: 'payment_processing_fee',
      valueCents: null,
      source: 'unknown',
      nativeField: null,
      presence: 'missing',
      capturedAt,
      note: 'Taxa de processamento não vem em GET /v1/order/order/detail; depende de API financeira oficial ou extrato.',
    }),
    partial_net_before_processing_fee: makeEvidence({
      component: 'partial_net_before_processing_fee',
      valueCents: partialNetBeforeProcessingFeeCents,
      source:
        partialNetBeforeProcessingFeeCents !== null ? 'internally_calculated' : 'unknown',
      nativeField: null,
      presence:
        partialNetBeforeProcessingFeeCents !== null
          ? partialNetBeforeProcessingFeeCents === 0
            ? 'present_zero'
            : 'present_valid'
          : 'missing',
      capturedAt,
      note: 'Subtotal parcial calculado antes da taxa de processamento; não constitui repasse oficial nem liquidação confirmada.',
      evidence: {
        isOfficialPayout: false,
        formula:
          'productsGrossCents - merchantItemDiscountCents - merchantDeliverySubsidyCents - platformCommissionCents - logisticsCostCents',
        missingOfficialComponents: ['payment_processing_fee', 'settlement_adjustments'],
      },
    }),
    demonstrated_payout: makeEvidence({
      component: 'demonstrated_payout',
      valueCents: null,
      source: 'unknown',
      nativeField: null,
      presence: 'missing',
      capturedAt,
      note: 'Ganho líquido demonstrado completo ausente na API de pedidos (falta taxa de processamento / extrato oficial).',
    }),
    confirmed_payout: makeEvidence({
      component: 'confirmed_payout',
      valueCents: null,
      source: 'unknown',
      nativeField: null,
      presence: 'missing',
      capturedAt,
      note: 'Liquidação bancária confirmada depende de extrato oficial ou API financeira comprovada.',
    }),
    provider_real_price_unverified: evidenceFromParsed(
      'provider_real_price_unverified',
      providerRealPriceParsed,
      capturedAt,
      'Campo legado price.real_price registrado apenas como sinal não classificado como repasse oficial comprovado.',
    ),
  };

  return {
    provider: '99food',
    schemaVersion: 'mvp10.4-v1',
    capturedAt,
    externalOrderId: input.externalOrderId,
    deliveryOwnership: input.deliveryOwnership,
    fulfillmentType: input.fulfillmentType,
    collectionResponsibility: input.collectionResponsibility,
    externalPaymentStatus: input.externalPaymentStatus,
    productsGrossCents,
    itemsDiscountTotalCents: itemsDiscountParsed.valueCents,
    deliveryDiscountTotalCents: deliveryDiscountParsed.valueCents,
    couponDiscountCents: couponDiscountParsed.valueCents,
    storeChargedDeliveryPriceCents: storeChargedDeliveryParsed.valueCents,
    officialDeliveryPriceCents: deliveryPriceParsed.valueCents,
    serviceFeeCents: serviceFeeParsed.valueCents,
    platformCommissionCents,
    logisticsCostCents,
    refundPriceCents: refundPriceParsed.valueCents,
    inSaleRefundToCustomerFeeCents: inSaleRefundParsed.valueCents,
    mealTopUpPriceCents: mealTopUpParsed.valueCents,
    merchantItemDiscountCents,
    platformItemDiscountCents,
    merchantDeliverySubsidyCents,
    platformDeliverySubsidyCents,
    hasUnknownPromotionSemantics,
    promotions: normalizedPromotions,
    itemFinancials,
    officialCustomerPaidCents: realPayPriceParsed.valueCents,
    reconstructedCustomerPayableCents: input.reconstructedCustomerPayableCents,
    paymentProcessingFeeCents: null,
    partialNetBeforeProcessingFeeCents,
    demonstratedPayoutCents: null,
    confirmedPayoutCents: null,
    providerRealPriceCents: providerRealPriceParsed.valueCents,
    isOfficialPayoutConfirmed: false,
    isPartialSubtotalOfficialPayout: false,
    missingOfficialComponents,
    components,
  };
}

export interface PersistedOrderFinancialColumnsMapping {
  platformCommissionCents: number | null;
  logisticsCostCents: number | null;
  storeChargedDeliveryPriceCents: number | null;
  serviceFeeCents: number | null;
  merchantItemDiscountCents: number | null;
  platformItemDiscountCents: number | null;
  merchantDeliverySubsidyCents: number | null;
  platformDeliverySubsidyCents: number | null;
  paymentProcessingFeeCents: null;
  platformAdjustmentsCents: null;
  demonstratedPayoutCents: null;
  confirmedPayoutCents: null;
  financialProvenance: Record<
    string,
    {
      valueCents: number | null;
      source: Nine9FoodFinancialSource;
      nativeField: string | null;
      presence: Nine9FoodFieldPresence;
      capturedAt: string;
    }
  >;
}

/**
 * Mapeia `Nine9FoodStructuredFinancialBreakdown` (Fase 2A) para as colunas
 * persistíveis da Migration #31 (Fase 2B), preservando valores desconhecidos como `null`
 * e bloqueando promoção indevida de `price.real_price` ou subtotal parcial a repasse confirmado.
 */
export function mapBreakdownToPersistedFinancialColumns(
  breakdown: Nine9FoodStructuredFinancialBreakdown,
): PersistedOrderFinancialColumnsMapping {
  const toProv = (
    comp: Nine9FoodFinancialComponentEvidence | undefined,
    overrideSource?: Nine9FoodFinancialSource,
  ) => ({
    valueCents: comp?.valueCents ?? null,
    source: overrideSource ?? comp?.source ?? 'unknown',
    nativeField: comp?.nativeField ?? null,
    presence: comp?.presence ?? 'missing',
    capturedAt: comp?.capturedAt ?? breakdown.capturedAt,
  });

  const c = breakdown.components;
  return {
    platformCommissionCents: breakdown.platformCommissionCents,
    logisticsCostCents: breakdown.logisticsCostCents,
    storeChargedDeliveryPriceCents: breakdown.storeChargedDeliveryPriceCents,
    serviceFeeCents: breakdown.serviceFeeCents,
    merchantItemDiscountCents: breakdown.merchantItemDiscountCents,
    platformItemDiscountCents: breakdown.platformItemDiscountCents,
    merchantDeliverySubsidyCents: breakdown.merchantDeliverySubsidyCents,
    platformDeliverySubsidyCents: breakdown.platformDeliverySubsidyCents,
    paymentProcessingFeeCents: null,
    platformAdjustmentsCents: null,
    demonstratedPayoutCents: null,
    confirmedPayoutCents: null,
    financialProvenance: {
      platform_commission: toProv(c.platform_commission),
      logistics_cost: toProv(c.logistics_cost),
      store_charged_delivery_price: toProv(c.store_charged_delivery_price),
      service_fee: toProv(c.service_fee),
      merchant_item_discount: toProv(c.merchant_item_discount),
      platform_item_discount: toProv(c.platform_item_discount),
      merchant_delivery_subsidy: toProv(c.merchant_delivery_subsidy),
      platform_delivery_subsidy: toProv(c.platform_delivery_subsidy),
      customer_paid_official: toProv(c.customer_paid_official),
      reconstructed_customer_payable: toProv(c.reconstructed_customer_payable),
      payment_processing_fee: toProv(c.payment_processing_fee),
      demonstrated_payout: toProv(c.demonstrated_payout),
      confirmed_payout: toProv(c.confirmed_payout),
      expected_payout:
        breakdown.providerRealPriceCents !== null
          ? {
              valueCents: breakdown.providerRealPriceCents,
              source: 'unknown',
              nativeField: 'price.real_price',
              presence: c.provider_real_price_unverified?.presence ?? 'present_valid',
              capturedAt: breakdown.capturedAt,
            }
          : toProv(c.provider_real_price_unverified, 'unknown'),
    },
  };
}

export interface BuildFinancialReconciliationRpcPayloadOptions {
  source?: Nine9FoodFinancialSource;
  statementRef?: string | null;
  batchRef?: string | null;
  documentRevision?: number;
  forceCorrection?: boolean;
  settledAt?: string | null;
  competenceAt?: string | null;
  actorUserId?: string | null;
  statementId?: string | null;
  batchId?: string | null;
}

/**
 * Monta o payload estruturado para a RPC `reconcile_external_order_financials`
 * a partir de uma extração da Fase 2A (sem PII e sem fabricar taxa/repasse).
 */
export function build99FoodFinancialReconciliationPayload(
  breakdown: Nine9FoodStructuredFinancialBreakdown,
  options?: BuildFinancialReconciliationRpcPayloadOptions,
): Record<string, unknown> {
  const mapped = mapBreakdownToPersistedFinancialColumns(breakdown);
  const componentSources: Record<string, Nine9FoodFinancialSource> = {};
  const componentNativeFields: Record<string, string> = {};

  for (const [key, info] of Object.entries(mapped.financialProvenance)) {
    componentSources[key] = info.source;
    if (info.nativeField) {
      componentNativeFields[key] = info.nativeField;
    }
  }

  return {
    source: options?.source ?? 'official_order_api',
    statementRef: options?.statementRef ?? `order_api:${breakdown.externalOrderId}`,
    batchRef: options?.batchRef ?? null,
    documentRevision: options?.documentRevision ?? 1,
    forceCorrection: Boolean(options?.forceCorrection),
    currency: 'BRL',
    capturedAt: breakdown.capturedAt,
    settledAt: options?.settledAt ?? null,
    competenceAt: options?.competenceAt ?? null,
    actorUserId: options?.actorUserId ?? null,
    statementId: options?.statementId ?? null,
    batchId: options?.batchId ?? null,
    platformCommissionCents: mapped.platformCommissionCents,
    logisticsCostCents: mapped.logisticsCostCents,
    storeChargedDeliveryPriceCents: mapped.storeChargedDeliveryPriceCents,
    serviceFeeCents: mapped.serviceFeeCents,
    merchantItemDiscountCents: mapped.merchantItemDiscountCents,
    platformItemDiscountCents: mapped.platformItemDiscountCents,
    merchantDeliverySubsidyCents: mapped.merchantDeliverySubsidyCents,
    platformDeliverySubsidyCents: mapped.platformDeliverySubsidyCents,
    componentSources,
    componentNativeFields,
    financialSnapshotPatch: {
      structuredBreakdown: breakdown,
    },
  };
}
