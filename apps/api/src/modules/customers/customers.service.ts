import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CustomerDetail,
  CustomerOrderSummary,
  CustomerOverviewMetrics,
  CustomersListResponse,
  CustomersQuery,
  CustomerSummary,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class CustomersService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async listAdmin(
    tenantId: string,
    storeId: string,
    query: CustomersQuery,
  ): Promise<CustomersListResponse> {
    const PAGE_SIZE = 1000;
    let batchOffset = 0;

    // Agrupar pedidos por customer_id com paginação segura contra limites da Data API
    const customerOrdersMap = new Map<string, {
      totalOrders: number;
      validOrders: number;
      canceledOrders: number;
      totalSpentCents: number;
      firstOrderAt: string | null;
      lastOrderAt: string | null;
    }>();

    // Filtro de período direto no banco para evitar transferência desnecessária
    const now = new Date();
    let cutoffIso: string | null = null;
    if (query.period !== 'all') {
      const daysMap: Record<string, number> = {
        '7d': 7,
        '30d': 30,
        '90d': 90,
        '180d': 180,
      };
      const days = daysMap[query.period] || 30;
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      cutoffIso = cutoff.toISOString();
    }

    while (true) {
      let ordersQuery = this.db
        .from('orders')
        .select('id, customer_id, operational_status, total_cents, created_at, fulfillment_type')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId);

      if (cutoffIso) {
        ordersQuery = ordersQuery.gte('created_at', cutoffIso);
      }

      const { data: storeOrders, error: ordersError } = await ordersQuery
        .order('created_at', { ascending: false })
        .range(batchOffset, batchOffset + PAGE_SIZE - 1);

      if (ordersError) {
        throw new BadRequestException('Erro ao consultar histórico de pedidos da loja: ' + ordersError.message);
      }

      const orderRows = storeOrders || [];

      for (const ord of orderRows) {
        const cid = ord.customer_id;
        if (!cid) continue;

        let agg = customerOrdersMap.get(cid);
        if (!agg) {
          agg = {
            totalOrders: 0,
            validOrders: 0,
            canceledOrders: 0,
            totalSpentCents: 0,
            firstOrderAt: ord.created_at,
            lastOrderAt: ord.created_at,
          };
          customerOrdersMap.set(cid, agg);
        }

        agg.totalOrders += 1;
        const isCanceled = ord.operational_status === 'canceled';
        if (isCanceled) {
          agg.canceledOrders += 1;
        } else {
          agg.validOrders += 1;
          agg.totalSpentCents += Number(ord.total_cents || 0);
        }

        if (!agg.firstOrderAt || new Date(ord.created_at) < new Date(agg.firstOrderAt)) {
          agg.firstOrderAt = ord.created_at;
        }
        if (!agg.lastOrderAt || new Date(ord.created_at) > new Date(agg.lastOrderAt)) {
          agg.lastOrderAt = ord.created_at;
        }
      }

      if (orderRows.length < PAGE_SIZE) {
        break;
      }
      batchOffset += PAGE_SIZE;
    }

    const customerIds = Array.from(customerOrdersMap.keys());

    // Se a loja não tem pedidos, retorna lista vazia e métricas zeradas
    if (customerIds.length === 0) {
      return {
        data: [],
        total: 0,
        limit: query.limit,
        offset: query.offset,
        metrics: {
          totalCustomers: 0,
          newCustomers: 0,
          recurrentCustomers: 0,
          totalOrders: 0,
          totalSpentCents: 0,
          avgTicketCents: 0,
        },
      };
    }

    // 2. Buscar cadastros dos clientes pertencentes ao tenant em lotes seguros
    const customersMap = new Map<string, any>();
    const CUST_BATCH_SIZE = 500;
    for (let i = 0; i < customerIds.length; i += CUST_BATCH_SIZE) {
      const slice = customerIds.slice(i, i + CUST_BATCH_SIZE);
      const { data: customersData, error: customersError } = await this.db
        .from('customers')
        .select('id, name, phone, created_at, updated_at')
        .eq('tenant_id', tenantId)
        .in('id', slice);

      if (customersError) {
        throw new BadRequestException('Erro ao carregar clientes: ' + customersError.message);
      }

      for (const c of customersData || []) {
        customersMap.set(c.id, c);
      }
    }

    // 3. Montar lista consolidada de CustomerSummary
    const allSummaries: CustomerSummary[] = [];

    for (const [cid, agg] of customerOrdersMap.entries()) {
      const cust = customersMap.get(cid);
      if (!cust) continue;

      const avgTicketCents = agg.validOrders > 0
        ? Math.round(agg.totalSpentCents / agg.validOrders)
        : 0;

      allSummaries.push({
        id: cust.id,
        name: cust.name,
        phone: cust.phone,
        firstOrderAt: agg.firstOrderAt,
        lastOrderAt: agg.lastOrderAt,
        totalOrders: agg.totalOrders,
        validOrders: agg.validOrders,
        canceledOrders: agg.canceledOrders,
        totalSpentCents: agg.totalSpentCents,
        avgTicketCents,
      });
    }

    // 4. Aplicar Filtros
    let filtered = allSummaries;

    // Filtro de busca (nome ou telefone)
    if (query.search && query.search.trim().length > 0) {
      const term = query.search.trim().toLowerCase();
      const cleanDigits = term.replace(/\D/g, '');
      filtered = filtered.filter(c => {
        const nameMatch = c.name.toLowerCase().includes(term);
        const phoneMatch = cleanDigits.length > 0 && c.phone.replace(/\D/g, '').includes(cleanDigits);
        return nameMatch || phoneMatch;
      });
    }

    // Filtro de período (baseado na última compra)
    if (query.period !== 'all') {
      const daysMap: Record<string, number> = {
        '7d': 7,
        '30d': 30,
        '90d': 90,
        '180d': 180,
      };
      const days = daysMap[query.period] || 30;
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      filtered = filtered.filter(c => c.lastOrderAt && new Date(c.lastOrderAt) >= cutoff);
    }

    // Filtro de frequência
    if (query.frequency !== 'all') {
      const inactiveCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      if (query.frequency === 'new') {
        filtered = filtered.filter(c => c.validOrders === 1);
      } else if (query.frequency === 'recurrent') {
        filtered = filtered.filter(c => c.validOrders >= 2);
      } else if (query.frequency === 'inactive') {
        filtered = filtered.filter(c => !c.lastOrderAt || new Date(c.lastOrderAt) < inactiveCutoff);
      }
    }

    // 5. Calcular métricas gerais sobre a base filtrada
    let totalValidOrders = 0;
    let totalSpentCents = 0;
    let newCustomers = 0;
    let recurrentCustomers = 0;

    for (const c of filtered) {
      totalValidOrders += c.validOrders;
      totalSpentCents += c.totalSpentCents;
      if (c.validOrders === 1) newCustomers += 1;
      if (c.validOrders >= 2) recurrentCustomers += 1;
    }

    const avgTicketCents = totalValidOrders > 0
      ? Math.round(totalSpentCents / totalValidOrders)
      : 0;

    const metrics: CustomerOverviewMetrics = {
      totalCustomers: filtered.length,
      newCustomers,
      recurrentCustomers,
      totalOrders: totalValidOrders,
      totalSpentCents,
      avgTicketCents,
    };

    // 6. Ordenação (mais recentes primeiro) e Paginação
    filtered.sort((a, b) => {
      const timeA = a.lastOrderAt ? new Date(a.lastOrderAt).getTime() : 0;
      const timeB = b.lastOrderAt ? new Date(b.lastOrderAt).getTime() : 0;
      return timeB - timeA;
    });

    const total = filtered.length;
    const paged = filtered.slice(query.offset, query.offset + query.limit);

    return {
      data: paged,
      total,
      limit: query.limit,
      offset: query.offset,
      metrics,
    };
  }

  async getDetail(
    tenantId: string,
    storeId: string,
    customerId: string,
  ): Promise<CustomerDetail> {
    // 1. Consultar histórico completo de pedidos do cliente nesta loja para métricas reais e isolamento
    const PAGE_SIZE = 1000;
    let batchOffset = 0;
    let totalOrders = 0;
    let validOrders = 0;
    let canceledOrders = 0;
    let totalSpentCents = 0;
    let firstOrderAt: string | null = null;
    let lastOrderAt: string | null = null;

    while (true) {
      const { data: batch, error: batchError } = await this.db
        .from('orders')
        .select('operational_status, total_cents, created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .range(batchOffset, batchOffset + PAGE_SIZE - 1);

      if (batchError) {
        throw new BadRequestException('Erro ao consultar histórico de pedidos do cliente: ' + batchError.message);
      }

      const rows = batch || [];
      for (const ord of rows) {
        totalOrders += 1;
        const isCanceled = ord.operational_status === 'canceled';
        if (isCanceled) {
          canceledOrders += 1;
        } else {
          validOrders += 1;
          totalSpentCents += Number(ord.total_cents || 0);
        }

        if (!firstOrderAt || new Date(ord.created_at) < new Date(firstOrderAt)) {
          firstOrderAt = ord.created_at;
        }
        if (!lastOrderAt || new Date(ord.created_at) > new Date(lastOrderAt)) {
          lastOrderAt = ord.created_at;
        }
      }

      if (rows.length < PAGE_SIZE) {
        break;
      }
      batchOffset += PAGE_SIZE;
    }

    // Se o cliente não possui pedidos nesta unidade, rejeitar com 404
    // sem expor dados cadastrais (nome, telefone) a lojas sem relacionamento comercial
    if (totalOrders === 0) {
      throw new NotFoundException('Cliente não encontrado nesta unidade');
    }

    // 2. Buscar dados cadastrais do cliente garantindo tenant isolation
    const { data: customer, error: custError } = await this.db
      .from('customers')
      .select('id, tenant_id, name, phone, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .eq('id', customerId)
      .maybeSingle();

    if (custError) {
      throw new BadRequestException('Erro ao buscar cliente: ' + custError.message);
    }
    if (!customer) {
      throw new NotFoundException('Cliente não encontrado');
    }

    // 3. Buscar os 50 pedidos mais recentes com detalhes dos itens para exibição na UI
    const { data: recentOrders, error: ordersError } = await this.db
      .from('orders')
      .select('id, order_number, operational_status, fulfillment_type, total_cents, created_at, delivery_zone_name, order_items(id)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (ordersError) {
      throw new BadRequestException('Erro ao carregar pedidos recentes do cliente: ' + ordersError.message);
    }

    const formattedOrders: CustomerOrderSummary[] = (recentOrders || []).map(ord => {
      const itemsCount = Array.isArray(ord.order_items) ? ord.order_items.length : 0;
      return {
        id: ord.id,
        displayId: ord.order_number != null ? String(ord.order_number) : ord.id.slice(0, 8),
        operationalStatus: ord.operational_status,
        fulfillmentType: ord.fulfillment_type as 'delivery' | 'pickup',
        totalCents: Number(ord.total_cents || 0),
        createdAt: ord.created_at,
        itemsCount,
        deliveryZoneName: ord.delivery_zone_name || null,
      };
    });

    const avgTicketCents = validOrders > 0
      ? Math.round(totalSpentCents / validOrders)
      : 0;

    const summary: CustomerSummary = {
      id: customer.id,
      name: customer.name,
      phone: customer.phone,
      firstOrderAt,
      lastOrderAt,
      totalOrders,
      validOrders,
      canceledOrders,
      totalSpentCents,
      avgTicketCents,
    };

    return {
      customer: summary,
      orders: formattedOrders,
    };
  }
}

