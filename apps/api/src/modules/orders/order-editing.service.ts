import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  describeOrderEditError,
  evaluateOrderEditability,
  ORDER_EDIT_ERROR_MESSAGES,
  type CheckoutItemInput,
  type OrderEditBlocker,
  type OrderEditInput,
  type OrderEditLine,
  type OrderEditPreview,
  type OrderEditPreviewInput,
  type OrderEditPreviewLine,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { CombosService } from '../catalog/combos.service.js';
import { loadProductOptionOverrides } from '../catalog/modifier-rules-resolver.js';
import { PizzasService } from '../catalog/pizzas.service.js';
import { PrintingService } from '../printing/printing.service.js';

function fingerprint(value: unknown): string {
  const sort = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(sort)
      : item && typeof item === 'object'
        ? Object.keys(item as Record<string, unknown>)
            .sort()
            .reduce<Record<string, unknown>>((acc, key) => {
              acc[key] = sort((item as Record<string, unknown>)[key]);
              return acc;
            }, {})
        : item;
  return createHash('sha256').update(JSON.stringify(sort(value))).digest('hex');
}

interface ResolvedNewSnapshot {
  itemKind?: 'simple' | 'combo' | 'pizza';
  productId: string;
  productName: string;
  variantId: string;
  variantName: string;
  quantity: number;
  unitPriceCents: number;
  extrasCents: number;
  totalCents: number;
  notes?: string | null;
  modifiers: Array<{
    groupId: string;
    groupName: string;
    optionId: string;
    optionName: string;
    quantity: number;
    unitPriceCents: number;
    totalCents: number;
  }>;
  combo?: { comboVersion: number; picks: unknown[] };
  pizza?: unknown;
}

@Injectable()
export class OrderEditingService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
    @Optional() private readonly combos?: CombosService,
    @Optional() private readonly pizzas?: PizzasService,
    @Optional() private readonly printing?: PrintingService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async resolveCatalogItem(
    tenantId: string,
    storeId: string,
    item: CheckoutItemInput,
    notes?: string | null,
  ): Promise<ResolvedNewSnapshot> {
    if ('itemKind' in item && item.itemKind === 'pizza') {
      if (!this.pizzas) throw new ServiceUnavailableException('Pizzas indisponíveis no momento.');
      const resolved = await this.pizzas.quote(tenantId, storeId, item.productId, item.pizza);
      if (item.variantId !== resolved.variantId) {
        throw new BadRequestException('Tamanho de pizza inválido.');
      }
      return {
        itemKind: 'pizza',
        productId: item.productId,
        productName: resolved.pizzaName,
        variantId: resolved.variantId,
        variantName: resolved.sizeName,
        quantity: item.quantity,
        unitPriceCents: resolved.baseCents,
        extrasCents: resolved.extrasCents,
        totalCents: resolved.unitTotalCents * item.quantity,
        notes: notes ?? item.notes ?? null,
        modifiers: [],
        pizza: item.pizza,
      };
    }

    if ('itemKind' in item && item.itemKind === 'combo') {
      if (!this.combos) throw new ServiceUnavailableException('Combos indisponíveis no momento.');
      const resolved = await this.combos.quote(tenantId, storeId, {
        comboProductId: item.productId,
        comboVersion: item.combo.comboVersion,
        picks: item.combo.picks,
      });
      if (item.variantId !== resolved.comboVariantId) {
        throw new BadRequestException('Variação de combo inválida.');
      }
      return {
        itemKind: 'combo',
        productId: resolved.comboProductId,
        productName: resolved.comboName,
        variantId: resolved.comboVariantId,
        variantName: resolved.comboVariantName,
        quantity: item.quantity,
        unitPriceCents: Number(resolved.baseCents),
        extrasCents: Number(resolved.extrasCents),
        totalCents: Number(resolved.unitTotalCents) * item.quantity,
        notes: notes ?? null,
        modifiers: [],
        combo: { comboVersion: item.combo.comboVersion, picks: item.combo.picks },
      };
    }

    const product = await this.catalog.get('catalog_products', tenantId, item.productId);
    if (product.product_kind === 'combo') {
      throw new BadRequestException('Combos devem ser configurados antes da inclusão no pedido.');
    }
    if (product.product_kind === 'pizza') {
      throw new BadRequestException('Pizzas fracionadas devem ser configuradas com tamanho e sabores.');
    }
    const variants = await this.catalog.variantsForStore(tenantId, storeId, item.productId, 100, 0);
    const variant = variants.items.find(
      (row: any) => row.id === item.variantId && row.active && row.availability?.available,
    );
    if (!variant) {
      throw new BadRequestException(ORDER_EDIT_ERROR_MESSAGES.item_unavailable);
    }
    const quote = await this.catalog.price(tenantId, storeId, item.productId, item.variantId, item.selections);
    const links = await this.db
      .from('catalog_product_groups')
      .select('group_id')
      .eq('tenant_id', tenantId)
      .eq('product_id', item.productId);
    if (links.error) throw new InternalServerErrorException('Não foi possível validar complementos');
    const groupIds = (links.data ?? []).map((row: any) => row.group_id);
    const groups = groupIds.length
      ? await this.db.from('catalog_modifier_groups').select('id,name').eq('tenant_id', tenantId).in('id', groupIds)
      : { data: [], error: null };
    const options = groupIds.length
      ? await this.db
          .from('catalog_modifier_options')
          .select('id,group_id,name,price_cents')
          .eq('tenant_id', tenantId)
          .in('group_id', groupIds)
      : { data: [], error: null };
    const optionOverrides = groupIds.length
      ? await loadProductOptionOverrides(this.db, tenantId, [item.productId])
      : new Map();
    if (groups.error || options.error) {
      throw new InternalServerErrorException('Não foi possível validar complementos');
    }
    const groupNames = new Map((groups.data ?? []).map((g: any) => [g.id, g.name]));
    const optionRows = new Map((options.data ?? []).map((o: any) => [o.id, o]));
    return {
      itemKind: 'simple',
      productId: product.id,
      productName: product.name,
      variantId: variant.id,
      variantName: variant.name,
      quantity: item.quantity,
      unitPriceCents: quote.baseCents,
      extrasCents: quote.extrasCents,
      totalCents: quote.totalCents * item.quantity,
      notes: notes ?? null,
      modifiers: item.selections.map((selection) => {
        const option: any = optionRows.get(selection.optionId);
        if (!option) throw new BadRequestException('Complemento inválido');
        const ov = optionOverrides.get(`${item.productId}::${option.group_id}`)?.get(option.id);
        const effPriceCents = typeof ov?.price_cents === 'number' ? ov.price_cents : option.price_cents;
        return {
          groupId: option.group_id,
          groupName: String(groupNames.get(option.group_id) ?? ''),
          optionId: option.id,
          optionName: option.name,
          quantity: selection.quantity,
          unitPriceCents: effPriceCents,
          totalCents: effPriceCents * selection.quantity,
        };
      }),
    };
  }

  private async loadOrderContext(tenantId: string, storeId: string, orderId: string) {
    const { data: order, error } = await this.db
      .from('orders')
      .select(
        'id,order_number,commercial_version,source,external_provider,external_order_id,external_display_id,operational_status,payment_status,payment_method,change_for_cents,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,coupon_id,cashback_redeemed_cents,points_redeemed,order_items(id,product_id,product_name,variant_id,variant_name,quantity,unit_price_cents,extras_cents,total_cents,notes,item_kind,is_unmapped,external_item_id,order_item_modifiers(id,group_name,option_name,quantity))',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível consultar o pedido para edição');
    if (!order) throw new NotFoundException(ORDER_EDIT_ERROR_MESSAGES.order_not_found);

    const [runsRes, chargesRes, allocsRes] = await Promise.all([
      this.db
        .from('order_delivery_runs')
        .select('id,state')
        .eq('tenant_id', tenantId)
        .eq('order_id', orderId)
        .in('state', ['picked_up', 'en_route', 'at_destination', 'exception', 'delivered']),
      this.db
        .from('payment_charges')
        .select('id,status')
        .eq('tenant_id', tenantId)
        .eq('order_id', orderId)
        .in('status', ['created', 'unknown', 'pending', 'confirmed', 'partially_refunded', 'quarantined']),
      this.db
        .from('order_payment_allocations')
        .select('id,status,amount_cents')
        .eq('tenant_id', tenantId)
        .eq('order_id', orderId),
    ]);

    return {
      order: order as any,
      activeDeliveryRuns: runsRes.data ?? [],
      activeCharges: chargesRes.data ?? [],
      allocations: allocsRes.data ?? [],
    };
  }

  private async resolveEditLines(
    tenantId: string,
    storeId: string,
    order: any,
    lines: OrderEditLine[],
  ): Promise<{
    previewLines: OrderEditPreviewLine[];
    rpcItems: Array<Record<string, unknown>>;
    newSubtotalCents: number;
    hasQuantityReduction: boolean;
  }> {
    const existingById = new Map<string, any>(
      (order.order_items ?? []).map((it: any) => [String(it.id), it]),
    );
    const previewLines: OrderEditPreviewLine[] = [];
    const rpcItems: Array<Record<string, unknown>> = [];
    let newSubtotalCents = 0;
    let hasQuantityReduction = false;
    const keptIds = new Set<string>();

    for (const line of lines) {
      if (line.kind === 'keep') {
        const existing = existingById.get(line.orderItemId);
        if (!existing) throw new BadRequestException(ORDER_EDIT_ERROR_MESSAGES.order_item_not_found);
        keptIds.add(line.orderItemId);
        if (line.quantity < Number(existing.quantity)) hasQuantityReduction = true;
        const unitTotalCents = Number(existing.unit_price_cents) + Number(existing.extras_cents ?? 0);
        const totalCents = unitTotalCents * line.quantity;
        newSubtotalCents += totalCents;
        const effectiveNotes = line.notes !== undefined ? (line.notes?.trim() || null) : (existing.notes ?? null);
        previewLines.push({
          orderItemId: String(existing.id),
          productName: String(existing.product_name),
          variantName: existing.variant_name ?? null,
          quantity: line.quantity,
          modifiers: (existing.order_item_modifiers ?? [])
            .map((m: any) => `${m.quantity && m.quantity > 1 ? `${m.quantity}x ` : ''}${m.option_name ?? ''}`.trim())
            .filter(Boolean),
          notes: effectiveNotes,
          unitTotalCents,
          totalCents,
          isNew: false,
        });
        rpcItems.push({
          kind: 'keep',
          orderItemId: line.orderItemId,
          quantity: line.quantity,
          ...(line.notes !== undefined ? { notes: effectiveNotes } : {}),
        });
      } else {
        if (line.replacesOrderItemId && !existingById.has(line.replacesOrderItemId)) {
          throw new BadRequestException(ORDER_EDIT_ERROR_MESSAGES.order_item_not_found);
        }
        const snapshot = await this.resolveCatalogItem(tenantId, storeId, line.item, line.notes);
        newSubtotalCents += snapshot.totalCents;
        previewLines.push({
          orderItemId: null,
          productName: snapshot.productName,
          variantName: snapshot.variantName,
          quantity: snapshot.quantity,
          modifiers: snapshot.modifiers.map((m) => `${m.quantity > 1 ? `${m.quantity}x ` : ''}${m.optionName}`),
          notes: snapshot.notes ?? null,
          unitTotalCents: snapshot.unitPriceCents + snapshot.extrasCents,
          totalCents: snapshot.totalCents,
          isNew: true,
          replacesOrderItemId: line.replacesOrderItemId ?? null,
        });
        rpcItems.push({
          kind: 'new',
          ...(line.replacesOrderItemId ? { replacesOrderItemId: line.replacesOrderItemId } : {}),
          snapshot,
        });
      }
    }

    for (const existing of existingById.values()) {
      if (!keptIds.has(String(existing.id))) hasQuantityReduction = true;
    }

    return { previewLines, rpcItems, newSubtotalCents, hasQuantityReduction };
  }

  async previewEdit(
    tenantId: string,
    storeId: string,
    orderId: string,
    input: OrderEditPreviewInput,
  ): Promise<OrderEditPreview> {
    const { order, activeDeliveryRuns, activeCharges, allocations } = await this.loadOrderContext(
      tenantId,
      storeId,
      orderId,
    );
    const { previewLines, newSubtotalCents, hasQuantityReduction } = await this.resolveEditLines(
      tenantId,
      storeId,
      order,
      input.items,
    );

    const deliveryFeeCents = Number(order.delivery_fee_cents ?? 0);
    const discountCents = Number(order.discount_cents ?? 0);
    const previousSubtotalCents = Number(order.subtotal_cents ?? 0);
    const previousTotalCents = Number(order.total_cents ?? 0);
    const newTotalCents = newSubtotalCents + deliveryFeeCents - discountCents;
    const differenceCents = newTotalCents - previousTotalCents;

    const blockers: OrderEditBlocker[] = [];
    const pushBlocker = (code: keyof typeof ORDER_EDIT_ERROR_MESSAGES) => {
      if (!blockers.some((b) => b.code === code)) {
        blockers.push({ code, message: ORDER_EDIT_ERROR_MESSAGES[code] });
      }
    };

    const baseCheck = evaluateOrderEditability(order);
    if (!baseCheck.editable && baseCheck.code) pushBlocker(baseCheck.code);
    if (Number(order.cashback_redeemed_cents ?? 0) > 0 || Number(order.points_redeemed ?? 0) > 0) {
      pushBlocker('discount_recalculation_unsupported');
    }
    if (activeDeliveryRuns.length > 0) pushBlocker('delivery_already_in_progress');

    if (differenceCents !== 0) {
      if (newTotalCents <= 0) pushBlocker('order_total_must_be_positive');
      if (order.payment_status === 'paid') pushBlocker('paid_order_difference_unsupported');
      if (activeCharges.length > 0) pushBlocker('payment_charge_active');
      const nonPending = allocations.filter((a: any) => !['pending', 'canceled'].includes(String(a.status)));
      if (nonPending.length > 0) pushBlocker('payment_allocation_settled');
      const pendingAllocs = allocations.filter((a: any) => a.status === 'pending');
      if (pendingAllocs.length > 1) pushBlocker('payment_allocation_split');
      if (pendingAllocs.length === 1 && Number(pendingAllocs[0].amount_cents) !== previousTotalCents) {
        pushBlocker('payment_allocation_mismatch');
      }
    }

    const warnings: string[] = [];
    if (
      hasQuantityReduction &&
      (order.operational_status === 'preparing' || order.operational_status === 'ready')
    ) {
      warnings.push(
        'O pedido já está em preparo ou pronto: insumos de itens removidos ou reduzidos não serão devolvidos automaticamente ao estoque.',
      );
    }
    if (
      order.payment_method === 'cash' &&
      order.change_for_cents != null &&
      Number(order.change_for_cents) < newTotalCents
    ) {
      warnings.push(
        'O valor informado para troco ficou abaixo do novo total e será limpo após a confirmação.',
      );
    }

    return {
      orderId: String(order.id),
      version: Number(order.commercial_version ?? 1),
      operationalStatus: String(order.operational_status),
      paymentStatus: String(order.payment_status),
      previousSubtotalCents,
      newSubtotalCents,
      deliveryFeeCents,
      discountCents,
      previousTotalCents,
      newTotalCents,
      differenceCents,
      lines: previewLines,
      blockers,
      warnings,
    };
  }

  async editOrder(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: OrderEditInput,
  ) {
    const { order } = await this.loadOrderContext(tenantId, storeId, orderId);
    const { rpcItems } = await this.resolveEditLines(tenantId, storeId, order, input.items);

    const requestHash = fingerprint({
      orderId,
      expectedVersion: input.expectedVersion,
      expectedStatus: input.expectedStatus,
      expectedTotalCents: input.expectedTotalCents,
      reason: input.reason.trim(),
      items: input.items,
    });

    const { data, error } = await this.db.rpc('edit_order', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_expected_version: input.expectedVersion,
      p_expected_status: input.expectedStatus,
      p_reason: input.reason.trim(),
      p_payload: {
        expectedTotalCents: input.expectedTotalCents,
        items: rpcItems,
      },
    });

    if (error) {
      this.throwMappedEditError(error);
    }
    return data;
  }

  private throwMappedEditError(error: { code?: string; message?: string }): never {
    const msg = String(error.message ?? '');
    if (error.code === 'PT409' || msg.includes('stale_order_version')) {
      throw new ConflictException(ORDER_EDIT_ERROR_MESSAGES.stale_order_version);
    }
    if (msg.includes('order_edit_price_changed') || msg.includes('pizza_price_changed')) {
      throw new ConflictException(ORDER_EDIT_ERROR_MESSAGES.order_edit_price_changed);
    }
    if (msg.includes('idempotency_key_reused')) {
      throw new ConflictException(ORDER_EDIT_ERROR_MESSAGES.idempotency_key_reused);
    }
    if (msg.includes('insufficient_inventory')) {
      const detail = msg.split('insufficient_inventory:')[1]?.trim();
      throw new ConflictException(
        detail
          ? `Estoque insuficiente para o ingrediente "${detail}".`
          : ORDER_EDIT_ERROR_MESSAGES.insufficient_inventory,
      );
    }
    if (msg.includes('order_not_found')) {
      throw new NotFoundException(ORDER_EDIT_ERROR_MESSAGES.order_not_found);
    }
    for (const code of Object.keys(ORDER_EDIT_ERROR_MESSAGES)) {
      if (msg.includes(code)) {
        throw new BadRequestException(describeOrderEditError(code) ?? 'Não foi possível editar o pedido.');
      }
    }
    throw new BadRequestException('Não foi possível aplicar a edição do pedido.');
  }

  async listRevisions(tenantId: string, storeId: string, orderId: string) {
    const { data, error } = await this.db
      .from('order_revisions')
      .select(
        'id,revision_number,actor_user_id,reason,status_at_edit,payment_status_at_edit,version_before,version_after,previous_subtotal_cents,new_subtotal_cents,previous_total_cents,new_total_cents,difference_cents,previous_items,new_items,item_changes,inventory_adjustment,payment_adjustment,created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('order_id', orderId)
      .order('revision_number', { ascending: false });

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o histórico de edições do pedido');
    }
    const rows = data ?? [];
    const actorIds = Array.from(new Set(rows.map((r: any) => r.actor_user_id).filter(Boolean))) as string[];
    const actorMap = new Map<string, { full_name: string; email: string }>();
    if (actorIds.length > 0) {
      const { data: profiles } = await this.db.from('profiles').select('id,full_name,email').in('id', actorIds);
      for (const p of profiles ?? []) {
        actorMap.set(String(p.id), { full_name: String(p.full_name || ''), email: String(p.email || '') });
      }
    }
    return {
      items: rows.map((r: any) => ({
        ...r,
        actor: r.actor_user_id ? actorMap.get(String(r.actor_user_id)) ?? null : null,
      })),
    };
  }

  async reprintEditedOrder(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    revisionNumber?: number,
  ) {
    if (!this.printing) {
      throw new ServiceUnavailableException('Serviço de impressão indisponível.');
    }
    let query = this.db
      .from('order_revisions')
      .select('revision_number,reason,item_changes,difference_cents')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('order_id', orderId)
      .order('revision_number', { ascending: false })
      .limit(1);
    if (revisionNumber && revisionNumber > 0) {
      query = query.eq('revision_number', revisionNumber);
    }
    const { data: rev } = await query.maybeSingle();
    if (!rev) {
      throw new BadRequestException('Este pedido não possui alterações registradas para reimpressão.');
    }
    const changes = Array.isArray((rev as any).item_changes) ? (rev as any).item_changes : [];
    const summaryLines: string[] = [];
    for (const ch of changes) {
      if (ch.type === 'added') summaryLines.push(`+ ${ch.quantity}x ${ch.productName}`);
      else if (ch.type === 'removed') summaryLines.push(`- ${ch.quantity}x ${ch.productName}`);
      else if (ch.type === 'replaced') summaryLines.push(`TROCA: ${ch.fromProductName} -> ${ch.toProductName}`);
      else if (ch.type === 'quantity_changed') summaryLines.push(`QTD: ${ch.productName} (${ch.fromQuantity}x -> ${ch.toQuantity}x)`);
      else if (ch.type === 'notes_changed') summaryLines.push(`OBS: ${ch.productName}`);
    }
    if ((rev as any).reason) summaryLines.push(`Motivo: ${(rev as any).reason}`);

    return this.printing.enqueueOrderEditReprint({
      tenantId,
      storeId,
      orderId,
      revisionNumber: Number((rev as any).revision_number),
      editSummaryLines: summaryLines,
      actorUserId: actorId,
    });
  }
}