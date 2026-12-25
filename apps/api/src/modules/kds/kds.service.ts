import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  parseComboCompositionSnapshot,
  pizzaHistoricalDescription,
  type KdsOrderCard,
  type KdsOrdersQuery,
  type KdsOrdersResponse,
  type KdsTransitionInput,
  type OrderOperationalStatus,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { OrdersService } from '../orders/orders.service.js';

function mapOrderRowToKdsCard(row: any): KdsOrderCard {
  const rawHistory = Array.isArray(row.order_status_history) ? [...row.order_status_history] : [];
  rawHistory.sort((a: any, b: any) =>
    String(a.created_at || '').localeCompare(String(b.created_at || '')),
  );

  const findTimestamp = (status: OrderOperationalStatus): string | null => {
    const match = rawHistory.find((entry: any) => entry.new_status === status);
    return match ? String(match.created_at) : null;
  };

  const rawItems = Array.isArray(row.order_items) ? row.order_items : [];

  return {
    id: String(row.id),
    orderNumber: Number(row.order_number),
    source: row.source === '99food' ? '99food' : row.source === 'pos' ? 'pos' : 'storefront',
    externalDisplayId: row.external_display_id ?? null,
    hasUnmappedItems: Boolean(row.has_unmapped_items),
    fulfillmentType: row.fulfillment_type === 'delivery' ? 'delivery' : 'pickup',
    customerName: String(row.customer_name || 'Cliente Balcão'),
    operationalStatus: row.operational_status as OrderOperationalStatus,
    paymentMethod: row.payment_method as any,
    paymentStatus: row.payment_status as any,
    notes: row.notes ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    acceptedAt:
      findTimestamp('accepted') ??
      (row.operational_status === 'accepted' ? String(row.created_at) : null),
    preparingStartedAt: findTimestamp('preparing'),
    readyAt: findTimestamp('ready'),
    items: rawItems.map((item: any) => {
      const parsedCombo =
        item.item_kind === 'combo' ? parseComboCompositionSnapshot(item.composition_snapshot) : null;
      return {
        id: String(item.id),
        productName: String(item.product_name),
        variantName: item.item_kind==='pizza'?pizzaHistoricalDescription(item.composition_snapshot):String(item.variant_name),
        ...(item.item_kind==='pizza'?{itemKind:'pizza' as const}:{}),
        quantity: Number(item.quantity),
        notes: item.notes ?? null,
        modifiers: (Array.isArray(item.order_item_modifiers) ? item.order_item_modifiers : []).map(
          (mod: any) => ({
            id: String(mod.id),
            groupName: String(mod.group_name || ''),
            optionName: String(mod.option_name || ''),
            quantity: Number(mod.quantity || 1),
          }),
        ),
        ...(parsedCombo
          ? {
              itemKind: 'combo' as const,
              comboComponents: parsedCombo.components.map((c) => ({
                groupName: c.groupName,
                productName: c.productName,
                variantName: c.pizza?.flavors?.length
                  ? `${c.variantName} (${c.pizza.flavors.map((f) => `${f.numerator}/${f.denominator} ${f.name}`).join(' + ')})`
                  : c.variantName,
                modifiers: c.modifiers.map((m) => ({
                  groupName: m.groupName,
                  optionName: m.optionName,
                  quantity: m.quantity,
                })),
              })),
            }
          : {}),
      };
    }),
    statusHistory: rawHistory.map((entry: any) => ({
      id: String(entry.id),
      previousStatus: (entry.previous_status ?? null) as OrderOperationalStatus | null,
      newStatus: entry.new_status as OrderOperationalStatus,
      createdAt: String(entry.created_at),
      reason: entry.reason ?? null,
    })),
  };
}

@Injectable()
export class KdsService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly orders: OrdersService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listOrders(
    tenantId: string,
    storeId: string,
    query: KdsOrdersQuery,
  ): Promise<KdsOrdersResponse> {
    let listQuery = this.db
      .from('orders')
      .select(
        'id,order_number,source,external_display_id,has_unmapped_items,fulfillment_type,customer_name,operational_status,payment_method,payment_status,notes,created_at,updated_at,order_items(id,product_name,variant_name,quantity,notes,item_kind,composition_snapshot,order_item_modifiers(id,group_name,option_name,quantity)),order_status_history(id,previous_status,new_status,created_at,reason)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

    if (query.status === 'all') {
      listQuery = listQuery.in('operational_status', ['accepted', 'preparing', 'ready']);
    } else {
      listQuery = listQuery.eq('operational_status', query.status);
    }

    if (query.fulfillment !== 'all') {
      listQuery = listQuery.eq('fulfillment_type', query.fulfillment);
    }

    let countsQuery = this.db
      .from('orders')
      .select('operational_status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .in('operational_status', ['pending', 'accepted', 'preparing', 'ready']);

    if (query.fulfillment !== 'all') {
      countsQuery = countsQuery.eq('fulfillment_type', query.fulfillment);
    }

    const [ordersRes, countsRes] = await Promise.all([
      listQuery.order('created_at', { ascending: true }).limit(150),
      countsQuery.limit(500),
    ]);

    if (ordersRes.error || countsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os pedidos do KDS');
    }

    const counts = {
      pending: 0,
      accepted: 0,
      preparing: 0,
      ready: 0,
    };
    for (const row of countsRes.data ?? []) {
      const st = row.operational_status as keyof typeof counts;
      if (st in counts) {
        counts[st] += 1;
      }
    }

    return {
      items: (ordersRes.data ?? []).map(mapOrderRowToKdsCard),
      counts,
      generatedAt: new Date().toISOString(),
    };
  }

  async getOrderDetail(
    tenantId: string,
    storeId: string,
    orderId: string,
  ): Promise<KdsOrderCard> {
    const { data, error } = await this.db
      .from('orders')
      .select(
        'id,order_number,source,external_display_id,has_unmapped_items,fulfillment_type,customer_name,operational_status,payment_method,payment_status,notes,created_at,updated_at,order_items(id,product_name,variant_name,quantity,notes,item_kind,composition_snapshot,order_item_modifiers(id,group_name,option_name,quantity)),order_status_history(id,previous_status,new_status,created_at,reason)',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', orderId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar detalhes do pedido');
    }
    if (!data) {
      throw new NotFoundException('Pedido não encontrado nesta unidade');
    }

    return mapOrderRowToKdsCard(data);
  }

  async transitionOrder(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string,
    input: KdsTransitionInput,
  ) {
    const valid =
      (input.expectedStatus === 'accepted' && input.nextStatus === 'preparing') ||
      (input.expectedStatus === 'preparing' && input.nextStatus === 'ready');

    if (!valid) {
      throw new BadRequestException('Transição de preparo não permitida no KDS');
    }

    return this.orders.transition(tenantId, storeId, orderId, actorId, {
      expectedStatus: input.expectedStatus,
      nextStatus: input.nextStatus,
    });
  }
}

