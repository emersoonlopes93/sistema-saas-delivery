import { parseComboCompositionSnapshot } from './combos.js';
import { z } from 'zod';
import { checkoutItemInputSchema, orderOperationalStatusSchema } from './orders.js';

const uuid = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

/** Estados operacionais em que a edição comercial pode ser avaliada (a decisão final é sempre do servidor). */
export const ORDER_EDITABLE_STATUSES = ['pending', 'accepted', 'preparing', 'ready'] as const;

export const orderEditKeepLineSchema = z
  .object({
    kind: z.literal('keep'),
    orderItemId: uuid,
    quantity: z.number().int().min(1).max(50),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export const orderEditNewLineSchema = z
  .object({
    kind: z.literal('new'),
    /** Item atual do pedido que este item substitui (registrado como "substituído" na revisão). */
    replacesOrderItemId: uuid.optional(),
    item: checkoutItemInputSchema,
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export const orderEditLineSchema = z.discriminatedUnion('kind', [orderEditKeepLineSchema, orderEditNewLineSchema]);
export type OrderEditLine = z.infer<typeof orderEditLineSchema>;

function checkLines(lines: OrderEditLine[], ctx: z.RefinementCtx) {
  const kept = new Set<string>();
  for (const line of lines) {
    if (line.kind === 'keep') {
      if (kept.has(line.orderItemId)) ctx.addIssue({ code: 'custom', message: 'Item repetido na edição' });
      kept.add(line.orderItemId);
    }
  }
  const replaced = new Set<string>();
  for (const line of lines) {
    if (line.kind === 'new' && line.replacesOrderItemId) {
      if (kept.has(line.replacesOrderItemId)) ctx.addIssue({ code: 'custom', message: 'Item substituído não pode permanecer no pedido' });
      if (replaced.has(line.replacesOrderItemId)) ctx.addIssue({ code: 'custom', message: 'Item substituído mais de uma vez' });
      replaced.add(line.replacesOrderItemId);
    }
  }
}

export const orderEditPreviewInputSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    expectedStatus: orderOperationalStatusSchema,
    items: z.array(orderEditLineSchema).min(1).max(50),
  })
  .strict()
  .superRefine((value, ctx) => checkLines(value.items, ctx));
export type OrderEditPreviewInput = z.infer<typeof orderEditPreviewInputSchema>;

export const orderEditInputSchema = z
  .object({
    idempotencyKey: uuid,
    expectedVersion: z.number().int().min(1),
    expectedStatus: orderOperationalStatusSchema,
    expectedTotalCents: cents,
    reason: z.string().trim().min(3, 'Informe o motivo da alteração').max(500),
    items: z.array(orderEditLineSchema).min(1).max(50),
  })
  .strict()
  .superRefine((value, ctx) => checkLines(value.items, ctx));
export type OrderEditInput = z.infer<typeof orderEditInputSchema>;

export type OrderEditChange =
  | { type: 'added'; productName: string; variantName?: string | null; quantity: number; totalCents: number }
  | { type: 'removed'; orderItemId: string; productName: string; variantName?: string | null; quantity: number; totalCents: number }
  | { type: 'quantity_changed' | 'notes_changed'; orderItemId: string; productName: string; variantName?: string | null; fromQuantity: number; toQuantity: number; fromNotes?: string | null; toNotes?: string | null }
  | { type: 'replaced'; orderItemId: string; fromProductName: string; fromVariantName?: string | null; fromQuantity: number; fromTotalCents: number; toProductName: string; toVariantName?: string | null; toQuantity: number; toTotalCents: number };

export interface OrderEditBlocker {
  code: OrderEditErrorCode;
  message: string;
}

export interface OrderEditPreviewLine {
  /** `orderItemId` quando mantido; `null` para item novo. */
  orderItemId: string | null;
  productName: string;
  variantName: string | null;
  quantity: number;
  modifiers: string[];
  notes: string | null;
  unitTotalCents: number;
  totalCents: number;
  isNew: boolean;
  replacesOrderItemId?: string | null;
}

export interface OrderEditPreview {
  orderId: string;
  version: number;
  operationalStatus: string;
  paymentStatus: string;
  previousSubtotalCents: number;
  newSubtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  previousTotalCents: number;
  newTotalCents: number;
  /** Positivo: diferença a cobrar; negativo: diferença a devolver. */
  differenceCents: number;
  lines: OrderEditPreviewLine[];
  blockers: OrderEditBlocker[];
  warnings: string[];
}

export const ORDER_EDIT_ERROR_MESSAGES = {
  marketplace_order_not_editable:
    'Pedidos de marketplace não podem ter itens ou valores alterados por aqui. Os dados comerciais originais da plataforma são preservados.',
  order_status_not_editable: 'O pedido já saiu para entrega, foi concluído ou cancelado e não pode mais ser editado.',
  order_payment_state_not_editable: 'O estado de pagamento deste pedido não permite edição.',
  discount_recalculation_unsupported:
    'Pedidos com cupom, cashback ou pontos ainda não podem ser editados automaticamente. Cancele e refaça o pedido ou ajuste manualmente.',
  delivery_already_in_progress: 'A entrega já foi iniciada pelo entregador. A edição comercial está bloqueada.',
  paid_order_difference_unsupported:
    'Este pedido já está pago e a alteração muda o valor. Cobrança complementar e estorno ainda não são suportados por esta tela; mantenha o mesmo total ou trate a diferença no meio de pagamento.',
  payment_charge_active:
    'Existe uma cobrança online ativa para este pedido. Alterar o valor exige cancelar ou estornar a cobrança antes.',
  payment_allocation_settled: 'O pagamento do pedido já foi recebido ou repassado. Alterar o valor não é permitido.',
  payment_allocation_split: 'O pagamento está dividido em várias formas e não pode ser recalculado automaticamente.',
  payment_allocation_mismatch: 'O valor registrado do pagamento diverge do total do pedido. Revise o financeiro antes de editar.',
  order_total_must_be_positive: 'O novo total do pedido precisa ser maior que zero.',
  stale_order_version: 'O pedido foi alterado por outra pessoa ou mudou de status. Atualize e revise novamente.',
  order_edit_price_changed: 'Os preços mudaram desde a revisão. Revise o novo total antes de confirmar.',
  idempotency_key_reused: 'Esta confirmação já foi utilizada com outro conteúdo. Revise e confirme novamente.',
  insufficient_inventory: 'Estoque insuficiente para a alteração.',
  order_requires_items: 'O pedido precisa ter pelo menos um item. Para desistir do pedido, use o cancelamento.',
  edit_reason_required: 'Informe o motivo da alteração.',
  order_not_found: 'Pedido não encontrado.',
  order_item_not_found: 'Um dos itens não pertence mais a este pedido. Atualize a tela.',
  item_unavailable: 'Um dos itens escolhidos não está disponível.',
  inventory_provenance_unavailable:
    'A ficha técnica deste pedido mudou após o aceite em versão anterior e não pode ser reconciliada automaticamente com segurança.',
  revision_superseded:
    'Esta revisão já foi superada por uma alteração mais recente do pedido. Reimprima a revisão atual.',
} as const;
export type OrderEditErrorCode = keyof typeof ORDER_EDIT_ERROR_MESSAGES;

export function describeOrderEditError(code: string | null | undefined): string | null {
  if (!code) return null;
  return (ORDER_EDIT_ERROR_MESSAGES as Record<string, string>)[code] ?? null;
}

// ---------------------------------------------------------------------------
// Origem do pedido e capacidades de marketplace
// ---------------------------------------------------------------------------

export interface OrderOriginInput {
  source?: string | null;
  external_provider?: string | null;
  external_order_id?: string | null;
  external_display_id?: string | null;
  order_number?: number | string | null;
}

export type MarketplaceProviderCode = '99food' | 'ifood';

export interface MarketplaceOrderCapabilities {
  label: string;
  /** Existe API oficial AUTORIZADA e implementada neste produto para alterar itens/valores do pedido? */
  merchantItemEditing: false;
  /** Associação operacional a produtos/insumos do cardápio (sem alterar o comercial). */
  operationalProductMapping: true;
  note: string;
}

/**
 * Capacidade por provedor. Nenhuma integração atual possui API oficial verificada e implementada para
 * edição comercial pelo lojista, então os dados comerciais originais permanecem imutáveis.
 */
export const MARKETPLACE_ORDER_CAPABILITIES: Record<MarketplaceProviderCode, MarketplaceOrderCapabilities> = {
  '99food': {
    label: '99Food',
    merchantItemEditing: false,
    operationalProductMapping: true,
    note: 'Nenhuma API oficial de alteração de itens/valores pelo lojista foi verificada. Alterações locais não seriam sincronizadas.',
  },
  ifood: {
    label: 'iFood',
    merchantItemEditing: false,
    operationalProductMapping: true,
    note: 'Alterações comerciais seguem eventos oficiais do iFood; edição local de itens/valores não é permitida.',
  },
};

export function marketplaceProviderOf(order: OrderOriginInput): MarketplaceProviderCode | null {
  const raw = order.external_provider || (order.source === '99food' || order.source === 'ifood' ? order.source : null);
  return raw === '99food' || raw === 'ifood' ? raw : null;
}

export function isMarketplaceOrder(order: OrderOriginInput): boolean {
  return marketplaceProviderOf(order) !== null || Boolean(order.external_order_id);
}

export interface OrderDisplayNumber {
  /** Texto principal: número comercial do marketplace quando existir. */
  primary: string;
  /** Número interno PedeHub como informação secundária (apenas marketplaces). */
  secondary: string | null;
  providerLabel: string | null;
  externalNumber: string | null;
  internalNumber: string;
  isMarketplace: boolean;
}

const MAX_EXTERNAL_DISPLAY_LENGTH = 16;

/** Normaliza o número comercial externo: preserva zeros à esquerda e descarta identificadores técnicos longos. */
export function normalizeExternalDisplayId(
  displayId: string | number | null | undefined,
  externalOrderId?: string | null,
): string | null {
  if (displayId === null || displayId === undefined) return null;
  const text = String(displayId).trim().replace(/^#+/, '').trim();
  if (!text || text.length > MAX_EXTERNAL_DISPLAY_LENGTH) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9\-_.]*$/.test(text)) return null;
  if (externalOrderId && text === String(externalOrderId).trim()) return null;
  return text;
}

export function resolveOrderDisplayNumber(order: OrderOriginInput): OrderDisplayNumber {
  const internalNumber = `#${order.order_number ?? '?'}`;
  const provider = marketplaceProviderOf(order);
  if (!provider) {
    return { primary: internalNumber, secondary: null, providerLabel: null, externalNumber: null, internalNumber, isMarketplace: false };
  }
  const label = MARKETPLACE_ORDER_CAPABILITIES[provider].label;
  const external = normalizeExternalDisplayId(order.external_display_id, order.external_order_id);
  if (external) {
    return {
      primary: `${label} · #${external}`,
      secondary: `PedeHub ${internalNumber}`,
      providerLabel: label,
      externalNumber: external,
      internalNumber,
      isMarketplace: true,
    };
  }
  return {
    primary: `${label} · PedeHub ${internalNumber}`,
    secondary: null,
    providerLabel: label,
    externalNumber: null,
    internalNumber,
    isMarketplace: true,
  };
}

/** Classifica o termo de busca de pedidos: número (interno ou comercial externo) ou nome. */
export function classifyOrderSearchTerm(raw: string): { kind: 'number'; digits: string; external: string } | { kind: 'text'; text: string } | null {
  const trimmed = raw.trim().replace(/^#+/, '').trim();
  if (!trimmed) return null;
  if (/^[0-9]+$/.test(trimmed)) return { kind: 'number', digits: trimmed, external: trimmed };
  if (/^[A-Za-z0-9][A-Za-z0-9\-_.]{0,15}$/.test(trimmed) && /[0-9]/.test(trimmed)) {
    return { kind: 'number', digits: '', external: trimmed };
  }
  return { kind: 'text', text: trimmed };
}

// ---------------------------------------------------------------------------
// Ligação para cliente (telefone virtual + identificador)
// ---------------------------------------------------------------------------

export interface DialTarget {
  /** URI `tel:` pronto para abrir o discador sem iniciar a ligação; `null` quando não houver telefone utilizável. */
  telUri: string | null;
  /** Texto exato a copiar (telefone e, se houver, `;identificador`). */
  copyText: string | null;
  phone: string | null;
  identifier: string | null;
  combined: boolean;
}

/**
 * Monta o número de discagem `telefone;identificador` com os campos oficiais do provedor.
 * Nunca presume que o identificador seja o número do pedido; só aceita dígitos (zeros à esquerda preservados).
 */
export function buildCustomerDialTarget(phone: string | null | undefined, identifier?: string | null): DialTarget {
  const raw = (phone ?? '').trim();
  if (!raw || /\*|privacy/i.test(raw)) {
    return { telUri: null, copyText: null, phone: null, identifier: null, combined: false };
  }
  let baseRaw = raw;
  let idRaw = (identifier ?? '').trim();
  if (!idRaw) {
    const match = raw.match(/^([^;,#]+)[;,#]\s*(\d{1,12})$/);
    if (match) {
      baseRaw = (match[1] ?? '').trim();
      idRaw = (match[2] ?? '').trim();
    }
  }
  const cleanedPhone = baseRaw.replace(/[^\d+]/g, '');
  const phoneDigits = cleanedPhone.replace(/\D/g, '');
  if (phoneDigits.length < 8) {
    return { telUri: null, copyText: null, phone: null, identifier: null, combined: false };
  }
  const validId = /^\d{1,12}$/.test(idRaw) ? idRaw : null;
  const copyText = validId ? `${cleanedPhone};${validId}` : cleanedPhone;
  return { telUri: `tel:${copyText}`, copyText, phone: cleanedPhone, identifier: validId, combined: Boolean(validId) };
}

// ---------------------------------------------------------------------------
// Rascunho de edição (compartilhado entre Gestor Web e Android)
// ---------------------------------------------------------------------------

export interface OrderEditDraftLine {
  key: string;
  orderItemId: string | null;
  productId?: string | null;
  variantId?: string | null;
  itemKind?: 'simple' | 'combo' | 'pizza';
  productName: string;
  variantName: string | null;
  quantity: number;
  notes: string | null;
  /** Total unitário (preço + complementos) conhecido para exibição provisória. */
  unitTotalCents: number;
  modifiers: string[];
  /** Composição detalhada (sabores, componentes de combo e complementos grátis/pagos). */
  summaryLines?: string[];
  /** Indica se a configuração histórica do item pode ser reaberta com fidelidade (IDs preservados). */
  reconfigurable?: boolean;
  reconfigureBlockedReason?: string | null;
  /** Configuração histórica hidratada a partir do pedido persistido (nunca gerada por nome). */
  originalConfig?: z.infer<typeof checkoutItemInputSchema> | null;
  originalVariantId?: string | null;
  originalConfigSignature?: string | null;
  isNew: boolean;
  replacesOrderItemId?: string | null;
  /** Item de catálogo a enviar ao servidor quando `isNew`. */
  item?: z.infer<typeof checkoutItemInputSchema>;
}

export interface OrderEditSourceItem {
  id: string;
  product_id?: string | null;
  variant_id?: string | null;
  item_kind?: string | null;
  product_name: string;
  variant_name?: string | null;
  quantity: number;
  unit_price_cents?: number | null;
  extras_cents?: number | null;
  total_cents?: number | null;
  notes?: string | null;
  combo_version?: number | null;
  pizza_version?: number | null;
  composition_snapshot?: unknown;
  order_item_modifiers?: {
    option_id?: string | null;
    option_name?: string | null;
    modifier_name?: string | null;
    name?: string | null;
    group_id?: string | null;
    group_name?: string | null;
    quantity?: number | null;
  }[] | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function expandPizzaFlavorSlots(
  rawPizza: Record<string, unknown>,
): { valid: true; parts: 1 | 2 | 3 | 4; sizeId: string; pizzaVersion: number; flavorIds: string[]; label: string } | { valid: false } {
  const sizeId = typeof rawPizza.sizeId === 'string' ? rawPizza.sizeId : '';
  const partsNum = Number(rawPizza.parts ?? 0);
  if (!isValidUuid(sizeId) || ![1, 2, 3, 4].includes(partsNum)) return { valid: false };
  const parts = partsNum as 1 | 2 | 3 | 4;
  const pzFlavors = Array.isArray(rawPizza.flavors) ? (rawPizza.flavors as Array<Record<string, unknown>>) : [];
  if (pzFlavors.length === 0) return { valid: false };

  const flavorIds: string[] = [];
  const labelParts: string[] = [];
  let sumSlots = 0;

  for (const f of pzFlavors) {
    if (!f || !isValidUuid(f.flavorId)) return { valid: false };
    const hasFrac = f.numerator != null || f.denominator != null;
    const num = hasFrac ? Number(f.numerator) : 1;
    const den = hasFrac ? Number(f.denominator) : parts;
    if (!Number.isInteger(num) || !Number.isInteger(den) || num < 1 || den < 1 || num > den) {
      return { valid: false };
    }
    const scaled = parts * num;
    if (scaled % den !== 0) return { valid: false };
    const slots = scaled / den;
    if (slots < 1 || slots > parts) return { valid: false };
    sumSlots += slots;
    for (let i = 0; i < slots; i += 1) flavorIds.push(f.flavorId);
    const fname = String(f.name ?? '').trim();
    if (fname) {
      labelParts.push(den === 1 && parts > 1 ? `${parts}/${parts} ${fname}` : hasFrac && (den !== parts || pzFlavors.length < parts) ? `${num}/${den} ${fname}` : fname);
    }
  }

  if (sumSlots !== parts || flavorIds.length !== parts) return { valid: false };
  const pizzaVersion = Number(rawPizza.pizzaVersion ?? 1);
  return {
    valid: true,
    parts,
    sizeId,
    pizzaVersion: Number.isInteger(pizzaVersion) && pizzaVersion >= 1 ? pizzaVersion : 1,
    flavorIds,
    label: labelParts.join(' / '),
  };
}

function normalizeSelections(sels: Array<{ optionId: string; quantity: number }> | undefined): Array<{ optionId: string; quantity: number }> {
  const agg = new Map<string, number>();
  for (const s of sels ?? []) {
    if (!s || !s.optionId || !Number.isFinite(s.quantity) || s.quantity <= 0) continue;
    agg.set(s.optionId, (agg.get(s.optionId) ?? 0) + Math.trunc(s.quantity));
  }
  return Array.from(agg.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([optionId, quantity]) => ({ optionId, quantity }));
}

export function canonicalEditItemConfigSignature(
  item: z.infer<typeof checkoutItemInputSchema> | null | undefined,
  variantId?: string | null,
): string | null {
  if (!item) return null;
  if ('itemKind' in item && item.itemKind === 'combo') {
    const picks = item.combo.picks.map((p) => {
      if (p.pizza) {
        return {
          groupId: p.groupId,
          itemId: p.itemId,
          pizza: {
            sizeId: p.pizza.sizeId,
            parts: p.pizza.parts,
            flavorIds: [...p.pizza.flavorIds],
            selections: normalizeSelections(p.pizza.selections),
          },
        };
      }
      return {
        groupId: p.groupId,
        itemId: p.itemId,
        selections: normalizeSelections(p.selections),
      };
    });
    return JSON.stringify({ kind: 'combo', productId: item.productId, variantId: variantId ?? item.variantId, picks });
  }
  if ('itemKind' in item && item.itemKind === 'pizza') {
    return JSON.stringify({
      kind: 'pizza',
      productId: item.productId,
      variantId: variantId ?? item.variantId,
      sizeId: item.pizza.sizeId,
      parts: item.pizza.parts,
      flavorIds: [...item.pizza.flavorIds],
      selections: normalizeSelections(item.pizza.selections),
    });
  }
  return JSON.stringify({
    kind: 'simple',
    productId: item.productId,
    variantId: variantId ?? item.variantId,
    selections: normalizeSelections('selections' in item ? item.selections : []),
  });
}

export function isSameItemConfig(
  originalLine: OrderEditDraftLine,
  nextItem: z.infer<typeof checkoutItemInputSchema>,
  nextVariantId?: string | null,
): boolean {
  if (!originalLine.originalConfigSignature) return false;
  const nextSig = canonicalEditItemConfigSignature(nextItem, nextVariantId ?? originalLine.variantId);
  return nextSig !== null && nextSig === originalLine.originalConfigSignature;
}

export function extractOrderItemEditMetadata(item: OrderEditSourceItem): {
  itemKind: 'simple' | 'combo' | 'pizza';
  modifiers: string[];
  summaryLines: string[];
  reconfigurable: boolean;
  reconfigureBlockedReason: string | null;
  originalConfig: z.infer<typeof checkoutItemInputSchema> | null;
  originalConfigSignature: string | null;
} {
  const kind: 'simple' | 'combo' | 'pizza' =
    item.item_kind === 'combo' || item.item_kind === 'pizza' ? item.item_kind : 'simple';

  const rawMods = item.order_item_modifiers ?? [];
  const modLabels = rawMods
    .map((m) => {
      const name = (m.option_name ?? m.modifier_name ?? m.name ?? '').trim();
      if (!name) return '';
      const qty = Math.max(1, Number(m.quantity ?? 1));
      return `${qty}× ${name}`;
    })
    .filter(Boolean);

  if (kind === 'combo') {
    const snap = parseComboCompositionSnapshot(item.composition_snapshot);
    if (!snap || snap.components.length === 0) {
      return {
        itemKind: 'combo',
        modifiers: modLabels,
        summaryLines: modLabels,
        reconfigurable: false,
        reconfigureBlockedReason:
          'A composição histórica deste combo não está disponível para edição direta. Para alterar, substitua o produto explicitamente.',
        originalConfig: null,
        originalConfigSignature: null,
      };
    }

    const summaryLines: string[] = [];
    const picks: Array<{
      groupId: string;
      itemId: string;
      selections: Array<{ optionId: string; quantity: number }>;
      pizza?: {
        pizzaVersion: number;
        sizeId: string;
        parts: 1 | 2 | 3 | 4;
        flavorIds: string[];
        selections: Array<{ optionId: string; quantity: number }>;
      };
    }> = [];
    let allIdsValid = isValidUuid(item.product_id) && isValidUuid(item.variant_id);

    for (const comp of snap.components) {
      const base = `${comp.productName}${comp.variantName ? ` (${comp.variantName})` : ''}`;
      const compMods = comp.modifiers ?? [];
      const compModLabels = compMods
        .map((m) => `${Math.max(1, Number(m.quantity ?? 1))}× ${m.optionName}`)
        .filter(Boolean);

      if (comp.componentKind === 'pizza' && comp.pizza) {
        const fls = (comp.pizza.flavors ?? []).map((f) => f.name).filter(Boolean);
        summaryLines.push(fls.length ? `${base}: ${fls.join(' / ')}` : base);
      } else {
        summaryLines.push(base);
      }
      for (const lbl of compModLabels) {
        summaryLines.push(`  + ${lbl}`);
      }

      if (!isValidUuid(comp.groupId) || !isValidUuid(comp.itemId)) {
        allIdsValid = false;
        continue;
      }

      const sels: Array<{ optionId: string; quantity: number }> = [];
      for (const m of compMods) {
        if (!isValidUuid(m.optionId)) {
          allIdsValid = false;
        } else {
          sels.push({ optionId: m.optionId, quantity: Math.max(1, Math.trunc(Number(m.quantity ?? 1))) });
        }
      }

      if (comp.componentKind === 'pizza' && comp.pizza) {
        const expanded = expandPizzaFlavorSlots(comp.pizza as unknown as Record<string, unknown>);
        if (!expanded.valid) {
          allIdsValid = false;
        } else {
          if (expanded.label) summaryLines[summaryLines.length - compModLabels.length - 1] = `${base}: ${expanded.label}`;
          picks.push({
            groupId: comp.groupId,
            itemId: comp.itemId,
            selections: [],
            pizza: {
              pizzaVersion: expanded.pizzaVersion,
              sizeId: expanded.sizeId,
              parts: expanded.parts,
              flavorIds: expanded.flavorIds,
              selections: normalizeSelections(sels),
            },
          });
        }
      } else {
        picks.push({
          groupId: comp.groupId,
          itemId: comp.itemId,
          selections: normalizeSelections(sels),
        });
      }
    }

    if (!allIdsValid || picks.length !== snap.components.length) {
      return {
        itemKind: 'combo',
        modifiers: modLabels,
        summaryLines,
        reconfigurable: false,
        reconfigureBlockedReason:
          'Alguns IDs históricos deste combo não estão disponíveis. As escolhas originais estão exibidas abaixo; para alterar, substitua o produto explicitamente.',
        originalConfig: null,
        originalConfigSignature: null,
      };
    }

    const config = {
      itemKind: 'combo' as const,
      productId: item.product_id!,
      variantId: item.variant_id!,
      quantity: item.quantity,
      combo: {
        comboVersion: Number(item.combo_version ?? snap.comboVersion),
        picks,
      },
    } as z.infer<typeof checkoutItemInputSchema>;

    return {
      itemKind: 'combo',
      modifiers: modLabels,
      summaryLines,
      reconfigurable: true,
      reconfigureBlockedReason: null,
      originalConfig: config,
      originalConfigSignature: canonicalEditItemConfigSignature(config, item.variant_id),
    };
  }

  if (kind === 'pizza') {
    const raw = item.composition_snapshot && typeof item.composition_snapshot === 'object' && !Array.isArray(item.composition_snapshot)
      ? (item.composition_snapshot as Record<string, unknown>)
      : null;
    const pzFlavors = raw && Array.isArray(raw.flavors) ? (raw.flavors as Array<Record<string, unknown>>) : [];
    const summaryLines: string[] = [];
    if (raw) {
      const flNames = pzFlavors.map((f) => String(f.name ?? '')).filter(Boolean);
      if (flNames.length) summaryLines.push(`Sabores: ${flNames.join(' / ')}`);
    }
    for (const lbl of modLabels) summaryLines.push(`+ ${lbl}`);

    const expanded = raw ? expandPizzaFlavorSlots(raw) : { valid: false as const };
    let validIds = expanded.valid && isValidUuid(item.product_id) && isValidUuid(item.variant_id);
    const sels: Array<{ optionId: string; quantity: number }> = [];
    for (const m of rawMods) {
      if (!isValidUuid(m.option_id)) validIds = false;
      else sels.push({ optionId: m.option_id, quantity: Math.max(1, Math.trunc(Number(m.quantity ?? 1))) });
    }

    if (!validIds || !expanded.valid) {
      return {
        itemKind: 'pizza',
        modifiers: modLabels,
        summaryLines,
        reconfigurable: false,
        reconfigureBlockedReason:
          'Os sabores/adicionais históricos desta pizza não puderam ser recuperados por ID. Para alterar, substitua o produto explicitamente.',
        originalConfig: null,
        originalConfigSignature: null,
      };
    }

    if (expanded.label) summaryLines[0] = `Sabores: ${expanded.label}`;
    const pzVer = Number(item.pizza_version ?? expanded.pizzaVersion);

    const config = {
      itemKind: 'pizza' as const,
      productId: item.product_id!,
      variantId: item.variant_id!,
      quantity: item.quantity,
      pizza: {
        pizzaVersion: Number.isInteger(pzVer) && pzVer >= 1 ? pzVer : expanded.pizzaVersion,
        sizeId: expanded.sizeId,
        parts: expanded.parts,
        flavorIds: expanded.flavorIds,
        selections: normalizeSelections(sels),
      },
    } as z.infer<typeof checkoutItemInputSchema>;

    return {
      itemKind: 'pizza',
      modifiers: modLabels,
      summaryLines,
      reconfigurable: true,
      reconfigureBlockedReason: null,
      originalConfig: config,
      originalConfigSignature: canonicalEditItemConfigSignature(config, item.variant_id),
    };
  }

  // simple
  const sels: Array<{ optionId: string; quantity: number }> = [];
  let validIds = isValidUuid(item.product_id) && isValidUuid(item.variant_id);
  for (const m of rawMods) {
    if (!isValidUuid(m.option_id)) validIds = false;
    else sels.push({ optionId: m.option_id, quantity: Math.max(1, Math.trunc(Number(m.quantity ?? 1))) });
  }

  if (!validIds) {
    return {
      itemKind: 'simple',
      modifiers: modLabels,
      summaryLines: modLabels.map((l) => `+ ${l}`),
      reconfigurable: false,
      reconfigureBlockedReason:
        'Alguns adicionais originais não possuem ID recuperável. Para alterar, substitua o produto explicitamente.',
      originalConfig: null,
      originalConfigSignature: null,
    };
  }

  const config = {
    itemKind: 'simple' as const,
    productId: item.product_id!,
    variantId: item.variant_id!,
    quantity: item.quantity,
    selections: normalizeSelections(sels),
  } as z.infer<typeof checkoutItemInputSchema>;

  return {
    itemKind: 'simple',
    modifiers: modLabels,
    summaryLines: modLabels.map((l) => `+ ${l}`),
    reconfigurable: true,
    reconfigureBlockedReason: null,
    originalConfig: config,
    originalConfigSignature: canonicalEditItemConfigSignature(config, item.variant_id),
  };
}

export function draftFromOrderItems(items: OrderEditSourceItem[]): OrderEditDraftLine[] {
  return items.map((item) => {
    const unit =
      item.unit_price_cents != null
        ? Number(item.unit_price_cents) + Number(item.extras_cents ?? 0)
        : Math.round(Number(item.total_cents ?? 0) / Math.max(item.quantity, 1));
    const meta = extractOrderItemEditMetadata(item);
    return {
      key: item.id,
      orderItemId: item.id,
      productId: item.product_id ?? null,
      variantId: item.variant_id ?? null,
      itemKind: meta.itemKind,
      productName: item.product_name,
      variantName: item.variant_name ?? null,
      quantity: item.quantity,
      notes: item.notes ?? null,
      unitTotalCents: unit,
      modifiers: meta.modifiers,
      summaryLines: meta.summaryLines,
      reconfigurable: meta.reconfigurable,
      reconfigureBlockedReason: meta.reconfigureBlockedReason,
      originalConfig: meta.originalConfig,
      originalVariantId: item.variant_id ?? null,
      originalConfigSignature: meta.originalConfigSignature,
      isNew: false,
    };
  });
}

export function setDraftQuantity(lines: OrderEditDraftLine[], key: string, quantity: number): OrderEditDraftLine[] {
  const next = Math.min(50, Math.max(1, Math.trunc(quantity)));
  return lines.map((line) => (line.key === key ? { ...line, quantity: next } : line));
}

export function setDraftNotes(lines: OrderEditDraftLine[], key: string, notes: string): OrderEditDraftLine[] {
  return lines.map((line) => (line.key === key ? { ...line, notes: notes.trim() ? notes : null } : line));
}

export function removeDraftLine(lines: OrderEditDraftLine[], key: string): OrderEditDraftLine[] {
  return lines.filter((line) => line.key !== key);
}

export function replaceDraftLine(lines: OrderEditDraftLine[], key: string, replacement: Omit<OrderEditDraftLine, 'key' | 'isNew' | 'replacesOrderItemId'>): OrderEditDraftLine[] {
  const target = lines.find((line) => line.key === key);
  if (!target) return lines;
  const replacesOrderItemId = target.isNew ? target.replacesOrderItemId ?? null : target.orderItemId;
  const next: OrderEditDraftLine = { ...replacement, key: `new-${key}-${lines.length}`, isNew: true, replacesOrderItemId };
  return lines.map((line) => (line.key === key ? next : line));
}

export function addDraftLine(lines: OrderEditDraftLine[], line: Omit<OrderEditDraftLine, 'key' | 'isNew'>, key: string): OrderEditDraftLine[] {
  return [...lines, { ...line, key, isNew: true }];
}

export function draftToEditLines(lines: OrderEditDraftLine[]): OrderEditLine[] {
  return lines.map((line): OrderEditLine => {
    if (!line.isNew && line.orderItemId) {
      return { kind: 'keep', orderItemId: line.orderItemId, quantity: line.quantity, notes: line.notes };
    }
    if (!line.item) throw new Error('Item novo sem dados de catálogo');
    return {
      kind: 'new',
      ...(line.replacesOrderItemId ? { replacesOrderItemId: line.replacesOrderItemId } : {}),
      item: { ...line.item, quantity: line.quantity } as z.infer<typeof checkoutItemInputSchema>,
      notes: line.notes,
    };
  });
}

export function isDraftChanged(original: OrderEditDraftLine[], draft: OrderEditDraftLine[]): boolean {
  if (original.length !== draft.length) return true;
  return draft.some((line, index) => {
    const base = original[index];
    return !base || line.isNew || line.orderItemId !== base.orderItemId || line.quantity !== base.quantity || (line.notes ?? '') !== (base.notes ?? '');
  });
}

/** Total provisório (apenas exibição): o servidor devolve o total autoritativo na prévia. */
export function estimateDraftSubtotalCents(lines: OrderEditDraftLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity * line.unitTotalCents, 0);
}

/** Verificação consultiva no cliente; o servidor repete todas as validações. */
export function evaluateOrderEditability(order: OrderOriginInput & {
  operational_status: string;
  payment_status?: string | null;
  discount_cents?: number | null;
  coupon_id?: string | null;
}): { editable: boolean; code?: OrderEditErrorCode; message?: string } {
  if (isMarketplaceOrder(order)) return { editable: false, code: 'marketplace_order_not_editable', message: ORDER_EDIT_ERROR_MESSAGES.marketplace_order_not_editable };
  if (!(ORDER_EDITABLE_STATUSES as readonly string[]).includes(order.operational_status)) {
    return { editable: false, code: 'order_status_not_editable', message: ORDER_EDIT_ERROR_MESSAGES.order_status_not_editable };
  }
  if (order.payment_status && !['pending', 'paid'].includes(order.payment_status)) {
    return { editable: false, code: 'order_payment_state_not_editable', message: ORDER_EDIT_ERROR_MESSAGES.order_payment_state_not_editable };
  }
  if ((order.discount_cents ?? 0) > 0 || order.coupon_id) {
    return { editable: false, code: 'discount_recalculation_unsupported', message: ORDER_EDIT_ERROR_MESSAGES.discount_recalculation_unsupported };
  }
  return { editable: true };
}
/** Assinatura determinística do rascunho para amarrar o preview exatamente ao conteúdo e versão vigentes. */
export function computeDraftSignature(
  lines: OrderEditDraftLine[],
  expectedVersion: number,
  expectedStatus: string,
): string {
  try {
    return JSON.stringify({
      v: expectedVersion,
      s: expectedStatus,
      lines: draftToEditLines(lines),
    });
  } catch {
    return `invalid:${lines.length}:${expectedVersion}:${expectedStatus}`;
  }
}