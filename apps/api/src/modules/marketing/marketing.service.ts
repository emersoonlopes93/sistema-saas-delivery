import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type {
  CashbackSettingsInput,
  CouponRecord,
  CouponValidationResult,
  CreateCampaignInput,
  CreateCouponInput,
  CreateLoyaltyRewardInput,
  CrmSegmentsQuery,
  CustomerLoyaltyWallet,
  LoyaltyPointsSettingsInput,
  MarketingOverview,
  UpdateCampaignInput,
  UpdateCouponInput,
  UpdateLoyaltyRewardInput,
  ValidateCouponInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { evaluateCouponPolicy, hashCustomerPhone, type CouponPolicyRow } from './coupon-engine.js';

@Injectable()
export class MarketingService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async logAudit(
    tenantId: string,
    storeId: string,
    entityType: string,
    entityId: string | null,
    action: string,
    actorId: string | null,
    payload: Record<string, unknown>,
  ) {
    await this.db.from('marketing_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      entity_type: entityType,
      entity_id: entityId,
      action,
      actor_user_id: actorId,
      payload_json: payload,
    });
  }

  private mapCoupon(row: any, stats?: { count: number; discountCents: number }): CouponRecord {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      code: String(row.code),
      name: String(row.name),
      description: row.description ?? null,
      discountType: row.discount_type,
      discountValue: Number(row.discount_value),
      maxDiscountCents: row.max_discount_cents != null ? Number(row.max_discount_cents) : null,
      minOrderCents: Number(row.min_order_cents ?? 0),
      appliesToFulfillment: row.applies_to_fulfillment ?? 'both',
      firstOrderOnly: Boolean(row.first_order_only),
      maxTotalUses: row.max_total_uses != null ? Number(row.max_total_uses) : null,
      maxUsesPerCustomer: row.max_uses_per_customer != null ? Number(row.max_uses_per_customer) : null,
      eligibleProductIds: Array.isArray(row.eligible_product_ids) ? row.eligible_product_ids : [],
      eligibleCategoryIds: Array.isArray(row.eligible_category_ids) ? row.eligible_category_ids : [],
      startsAt: row.starts_at ?? null,
      expiresAt: row.expires_at ?? null,
      active: Boolean(row.active),
      totalRedemptions: stats?.count ?? 0,
      totalDiscountGrantedCents: stats?.discountCents ?? 0,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async listCoupons(tenantId: string, storeId: string): Promise<CouponRecord[]> {
    const [couponsRes, redemptionsRes] = await Promise.all([
      this.db
        .from('coupons')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .order('created_at', { ascending: false }),
      this.db
        .from('coupon_redemptions')
        .select('coupon_id, discount_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'applied'),
    ]);

    if (couponsRes.error) {
      throw new InternalServerErrorException('Não foi possível listar cupons: ' + couponsRes.error.message);
    }

    const statsMap = new Map<string, { count: number; discountCents: number }>();
    for (const r of redemptionsRes.data ?? []) {
      const prev = statsMap.get(r.coupon_id) ?? { count: 0, discountCents: 0 };
      prev.count += 1;
      prev.discountCents += Number(r.discount_cents ?? 0);
      statsMap.set(r.coupon_id, prev);
    }

    return (couponsRes.data ?? []).map((row: any) => this.mapCoupon(row, statsMap.get(row.id)));
  }

  async createCoupon(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateCouponInput,
  ): Promise<CouponRecord> {
    const { data, error } = await this.db
      .from('coupons')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
        description: input.description ?? null,
        discount_type: input.discountType,
        discount_value: input.discountValue,
        max_discount_cents: input.maxDiscountCents ?? null,
        min_order_cents: input.minOrderCents ?? 0,
        applies_to_fulfillment: input.appliesToFulfillment ?? 'both',
        first_order_only: Boolean(input.firstOrderOnly),
        max_total_uses: input.maxTotalUses ?? null,
        max_uses_per_customer: input.maxUsesPerCustomer ?? null,
        eligible_product_ids: input.eligibleProductIds ?? [],
        eligible_category_ids: input.eligibleCategoryIds ?? [],
        starts_at: input.startsAt ?? null,
        expires_at: input.expiresAt ?? null,
        active: input.active ?? true,
        created_by_user_id: actorId,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new ConflictException(`Já existe um cupom com o código "${input.code}" nesta unidade.`);
      }
      throw new BadRequestException('Não foi possível criar o cupom: ' + error.message);
    }

    await this.logAudit(tenantId, storeId, 'coupon', data.id, 'create', actorId, { code: data.code });
    return this.mapCoupon(data);
  }

  async updateCoupon(
    tenantId: string,
    storeId: string,
    couponId: string,
    actorId: string,
    input: UpdateCouponInput,
  ): Promise<CouponRecord> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.description !== undefined) patch.description = input.description;
    if (input.discountType !== undefined) patch.discount_type = input.discountType;
    if (input.discountValue !== undefined) patch.discount_value = input.discountValue;
    if (input.maxDiscountCents !== undefined) patch.max_discount_cents = input.maxDiscountCents;
    if (input.minOrderCents !== undefined) patch.min_order_cents = input.minOrderCents;
    if (input.appliesToFulfillment !== undefined) patch.applies_to_fulfillment = input.appliesToFulfillment;
    if (input.firstOrderOnly !== undefined) patch.first_order_only = input.firstOrderOnly;
    if (input.maxTotalUses !== undefined) patch.max_total_uses = input.maxTotalUses;
    if (input.maxUsesPerCustomer !== undefined) patch.max_uses_per_customer = input.maxUsesPerCustomer;
    if (input.eligibleProductIds !== undefined) patch.eligible_product_ids = input.eligibleProductIds;
    if (input.eligibleCategoryIds !== undefined) patch.eligible_category_ids = input.eligibleCategoryIds;
    if (input.startsAt !== undefined) patch.starts_at = input.startsAt;
    if (input.expiresAt !== undefined) patch.expires_at = input.expiresAt;
    if (input.active !== undefined) patch.active = input.active;

    const { data, error } = await this.db
      .from('coupons')
      .update(patch)
      .eq('id', couponId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw new BadRequestException('Não foi possível atualizar o cupom: ' + error.message);
    }
    if (!data) {
      throw new NotFoundException('Cupom não encontrado nesta unidade.');
    }

    await this.logAudit(tenantId, storeId, 'coupon', couponId, 'update', actorId, patch);
    return this.mapCoupon(data);
  }

  /**
   * Motor compartilhado de validação de cupons (Storefront, PDV e Admin).
   */
  async validateCouponForStore(
    tenantId: string,
    storeId: string,
    input: ValidateCouponInput,
    options?: { consumerAccountId?: string | null },
  ): Promise<CouponValidationResult> {
    const normalizedCode = input.code.trim().toUpperCase();
    const { data: coupon, error } = await this.db
      .from('coupons')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('code', normalizedCode)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Falha ao validar cupom: ' + error.message);
    }

    if (!coupon) {
      return evaluateCouponPolicy({
        coupon: null,
        code: normalizedCode,
        fulfillmentType: input.fulfillmentType,
        items: input.items,
        totalUsesCount: 0,
        customerUsesCount: 0,
        customerPriorValidOrdersCount: 0,
        hasIdentifiableCustomer: false,
      });
    }

    const phoneHash = hashCustomerPhone(input.customerPhone);
    const consumerAccountId = options?.consumerAccountId ?? null;
    const phoneDigits = input.customerPhone ? input.customerPhone.replace(/\D/g, '') : '';
    let resolvedCustomerId = input.customerId ?? null;

    if (!resolvedCustomerId && consumerAccountId) {
      const { data: cust, error: custErr } = await this.db
        .from('customers')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('consumer_account_id', consumerAccountId)
        .maybeSingle();
      if (custErr) {
        throw new InternalServerErrorException('Falha ao identificar conta de cliente para cupom.');
      }
      if (cust?.id) resolvedCustomerId = cust.id;
    } else if (!resolvedCustomerId && phoneDigits.length >= 8) {
      const { data: cust, error: custErr } = await this.db
        .from('customers')
        .select('id')
        .eq('tenant_id', tenantId)
        .is('consumer_account_id', null)
        .eq('phone', phoneDigits)
        .maybeSingle();
      if (custErr) {
        throw new InternalServerErrorException('Falha ao consultar cliente visitante para cupom.');
      }
      if (cust?.id) resolvedCustomerId = cust.id;
    }

    // Enriquecer categoryId dos produtos caso o cliente não tenha enviado
    const missingCategoryIds = input.items.filter((i) => !i.categoryId).map((i) => i.productId);
    const categoryMap = new Map<string, string>();
    if (missingCategoryIds.length > 0) {
      const { data: prods, error: prodErr } = await this.db
        .from('catalog_products')
        .select('id, category_id')
        .eq('tenant_id', tenantId)
        .in('id', [...new Set(missingCategoryIds)]);
      if (prodErr) {
        throw new InternalServerErrorException('Falha ao consultar categorias elegíveis para o cupom.');
      }
      for (const p of prods ?? []) {
        if (p.category_id) categoryMap.set(p.id, p.category_id);
      }
    }

    const enrichedItems = input.items.map((item) => ({
      ...item,
      categoryId: item.categoryId ?? categoryMap.get(item.productId) ?? null,
    }));

    const { count: totalUsesCount, error: totalErr } = await this.db
      .from('coupon_redemptions')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('coupon_id', coupon.id)
      .eq('status', 'applied');

    if (totalErr) {
      throw new InternalServerErrorException('Falha ao verificar limite global do cupom.');
    }

    let customerUsesCount = 0;
    if (resolvedCustomerId || phoneHash) {
      let q = this.db
        .from('coupon_redemptions')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('coupon_id', coupon.id)
        .eq('status', 'applied');
      if (resolvedCustomerId && phoneHash) {
        q = q.or(`customer_id.eq.${resolvedCustomerId},customer_phone_hash.eq.${phoneHash}`);
      } else if (resolvedCustomerId) {
        q = q.eq('customer_id', resolvedCustomerId);
      } else if (phoneHash) {
        q = q.eq('customer_phone_hash', phoneHash);
      }
      const { count, error: custUseErr } = await q;
      if (custUseErr) {
        throw new InternalServerErrorException('Falha ao verificar limite de uso por cliente.');
      }
      customerUsesCount = count ?? 0;
    }

    let customerPriorValidOrdersCount = 0;
    const priorFilters: string[] = [];
    if (resolvedCustomerId) priorFilters.push(`customer_id.eq.${resolvedCustomerId}`);
    if (consumerAccountId) priorFilters.push(`consumer_account_id.eq.${consumerAccountId}`);
    if (phoneDigits.length >= 8) priorFilters.push(`customer_phone.eq.${phoneDigits}`);

    if (priorFilters.length > 0) {
      const { count, error: priorErr } = await this.db
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .neq('operational_status', 'canceled')
        .or(priorFilters.join(','));
      if (priorErr) {
        throw new InternalServerErrorException('Falha ao verificar elegibilidade de primeira compra.');
      }
      customerPriorValidOrdersCount = count ?? 0;
    }

    return evaluateCouponPolicy({
      coupon: coupon as CouponPolicyRow,
      code: normalizedCode,
      fulfillmentType: input.fulfillmentType,
      items: enrichedItems,
      totalUsesCount: totalUsesCount ?? 0,
      customerUsesCount,
      customerPriorValidOrdersCount,
      hasIdentifiableCustomer: Boolean(resolvedCustomerId || consumerAccountId || phoneHash),
    });
  }

  async getCashbackSettings(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('cashback_settings')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Erro ao carregar configuração de cashback');
    }

    return {
      enabled: data?.enabled ?? false,
      percentBps: Number(data?.percent_bps ?? 0),
      maxCashbackPerOrderCents:
        data?.max_cashback_per_order_cents != null ? Number(data.max_cashback_per_order_cents) : null,
      minOrderCents: Number(data?.min_order_cents ?? 0),
      expirationDays: data?.expiration_days != null ? Number(data.expiration_days) : null,
      allowWithCoupon: data?.allow_with_coupon ?? false,
    };
  }

  async upsertCashbackSettings(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CashbackSettingsInput,
  ) {
    const { data, error } = await this.db
      .from('cashback_settings')
      .upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          enabled: input.enabled,
          percent_bps: input.percentBps,
          max_cashback_per_order_cents: input.maxCashbackPerOrderCents ?? null,
          min_order_cents: input.minOrderCents ?? 0,
          expiration_days: input.expirationDays ?? null,
          allow_with_coupon: input.allowWithCoupon ?? false,
        },
        { onConflict: 'tenant_id,store_id' },
      )
      .select('*')
      .single();

    if (error) {
      throw new BadRequestException('Erro ao salvar configuração de cashback: ' + error.message);
    }

    await this.logAudit(tenantId, storeId, 'cashback_settings', null, 'upsert', actorId, input);
    return {
      enabled: data.enabled,
      percentBps: Number(data.percent_bps),
      maxCashbackPerOrderCents:
        data.max_cashback_per_order_cents != null ? Number(data.max_cashback_per_order_cents) : null,
      minOrderCents: Number(data.min_order_cents),
      expirationDays: data.expiration_days != null ? Number(data.expiration_days) : null,
      allowWithCoupon: Boolean(data.allow_with_coupon),
    };
  }

  async getPointsSettings(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('loyalty_points_settings')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Erro ao carregar configuração de pontos');
    }

    return {
      enabled: data?.enabled ?? false,
      pointsPerReal: Number(data?.points_per_real ?? 1),
      minPointsToRedeem: Number(data?.min_points_to_redeem ?? 100),
      expirationDays: data?.expiration_days != null ? Number(data.expiration_days) : null,
    };
  }

  async upsertPointsSettings(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: LoyaltyPointsSettingsInput,
  ) {
    const { data, error } = await this.db
      .from('loyalty_points_settings')
      .upsert(
        {
          tenant_id: tenantId,
          store_id: storeId,
          enabled: input.enabled,
          points_per_real: input.pointsPerReal,
          min_points_to_redeem: input.minPointsToRedeem,
          expiration_days: input.expirationDays ?? null,
        },
        { onConflict: 'tenant_id,store_id' },
      )
      .select('*')
      .single();

    if (error) {
      throw new BadRequestException('Erro ao salvar configuração de pontos: ' + error.message);
    }

    await this.logAudit(tenantId, storeId, 'loyalty_points_settings', null, 'upsert', actorId, input);
    return {
      enabled: data.enabled,
      pointsPerReal: Number(data.points_per_real),
      minPointsToRedeem: Number(data.min_points_to_redeem),
      expirationDays: data.expiration_days != null ? Number(data.expiration_days) : null,
    };
  }

  async listRewards(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('loyalty_rewards')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('points_cost', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Erro ao listar recompensas');
    }

    return (data ?? []).map((r: any) => ({
      id: String(r.id),
      name: String(r.name),
      description: r.description ?? null,
      pointsCost: Number(r.points_cost),
      discountCents: Number(r.discount_cents),
      active: Boolean(r.active),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async createReward(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateLoyaltyRewardInput,
  ) {
    const { data, error } = await this.db
      .from('loyalty_rewards')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name.trim(),
        description: input.description ?? null,
        points_cost: input.pointsCost,
        discount_cents: input.discountCents,
        active: input.active ?? true,
      })
      .select('*')
      .single();

    if (error) {
      throw new BadRequestException('Erro ao criar recompensa: ' + error.message);
    }

    await this.logAudit(tenantId, storeId, 'loyalty_reward', data.id, 'create', actorId, input);
    return {
      id: String(data.id),
      name: String(data.name),
      description: data.description ?? null,
      pointsCost: Number(data.points_cost),
      discountCents: Number(data.discount_cents),
      active: Boolean(data.active),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async updateReward(
    tenantId: string,
    storeId: string,
    rewardId: string,
    actorId: string,
    input: UpdateLoyaltyRewardInput,
  ) {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.description !== undefined) patch.description = input.description;
    if (input.pointsCost !== undefined) patch.points_cost = input.pointsCost;
    if (input.discountCents !== undefined) patch.discount_cents = input.discountCents;
    if (input.active !== undefined) patch.active = input.active;

    const { data, error } = await this.db
      .from('loyalty_rewards')
      .update(patch)
      .eq('id', rewardId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw new BadRequestException('Erro ao atualizar recompensa: ' + error.message);
    }
    if (!data) {
      throw new NotFoundException('Recompensa não encontrada nesta unidade.');
    }

    await this.logAudit(tenantId, storeId, 'loyalty_reward', rewardId, 'update', actorId, patch);
    return {
      id: String(data.id),
      name: String(data.name),
      description: data.description ?? null,
      pointsCost: Number(data.points_cost),
      discountCents: Number(data.discount_cents),
      active: Boolean(data.active),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async getCustomerWallet(
    tenantId: string,
    storeId: string,
    customerId: string,
  ): Promise<CustomerLoyaltyWallet> {
    const { data: customer, error: custError } = await this.db
      .from('customers')
      .select('id, name, phone')
      .eq('id', customerId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (custError || !customer) {
      throw new NotFoundException('Cliente não encontrado para esta empresa.');
    }

    const [cbRes, ptsRes, couponsRes] = await Promise.all([
      this.db
        .from('cashback_transactions')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .limit(100),
      this.db
        .from('loyalty_points_transactions')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .limit(100),
      this.db
        .from('coupon_redemptions')
        .select('id, order_id, discount_cents, status, created_at, coupons!inner(code)')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('customer_id', customerId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    const now = new Date();
    const soon = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    let cashbackBalanceCents = 0;
    let cashbackExpiringSoonCents = 0;
    let totalEarnedCashbackCents = 0;
    let totalRedeemedCashbackCents = 0;

    for (const tx of cbRes.data ?? []) {
      const notExpired = !tx.expires_at || new Date(tx.expires_at) > now;
      if (tx.type === 'earn') {
        totalEarnedCashbackCents += Number(tx.amount_cents);
        if (notExpired) {
          cashbackBalanceCents += Number(tx.remaining_cents);
          if (tx.expires_at && new Date(tx.expires_at) <= soon) {
            cashbackExpiringSoonCents += Number(tx.remaining_cents);
          }
        }
      } else if (tx.type === 'redeem') {
        totalRedeemedCashbackCents += Number(tx.amount_cents);
      }
    }

    let pointsBalance = 0;
    let pointsExpiringSoon = 0;
    let totalEarnedPoints = 0;
    let totalRedeemedPoints = 0;

    for (const tx of ptsRes.data ?? []) {
      const notExpired = !tx.expires_at || new Date(tx.expires_at) > now;
      if (tx.type === 'earn') {
        totalEarnedPoints += Number(tx.points);
        if (notExpired) {
          pointsBalance += Number(tx.remaining_points);
          if (tx.expires_at && new Date(tx.expires_at) <= soon) {
            pointsExpiringSoon += Number(tx.remaining_points);
          }
        }
      } else if (tx.type === 'redeem') {
        totalRedeemedPoints += Number(tx.points);
      }
    }

    return {
      customerId: String(customer.id),
      customerName: String(customer.name),
      customerPhone: String(customer.phone ?? ''),
      cashbackBalanceCents,
      cashbackExpiringSoonCents,
      pointsBalance,
      pointsExpiringSoon,
      totalEarnedCashbackCents,
      totalRedeemedCashbackCents,
      totalEarnedPoints,
      totalRedeemedPoints,
      cashbackHistory: (cbRes.data ?? []).map((tx: any) => ({
        id: String(tx.id),
        type: String(tx.type),
        amountCents: Number(tx.amount_cents),
        remainingCents: Number(tx.remaining_cents),
        orderId: tx.order_id ?? null,
        expiresAt: tx.expires_at ?? null,
        description: tx.description ?? null,
        createdAt: String(tx.created_at),
      })),
      pointsHistory: (ptsRes.data ?? []).map((tx: any) => ({
        id: String(tx.id),
        type: String(tx.type),
        points: Number(tx.points),
        remainingPoints: Number(tx.remaining_points),
        orderId: tx.order_id ?? null,
        rewardId: tx.reward_id ?? null,
        expiresAt: tx.expires_at ?? null,
        description: tx.description ?? null,
        createdAt: String(tx.created_at),
      })),
      couponsUsed: (couponsRes.data ?? []).map((r: any) => ({
        id: String(r.id),
        code: String(r.coupons?.code ?? ''),
        orderId: String(r.order_id),
        discountCents: Number(r.discount_cents),
        status: String(r.status),
        createdAt: String(r.created_at),
      })),
    };
  }

  async getSegments(tenantId: string, storeId: string, query: CrmSegmentsQuery) {
    const PAGE_SIZE = 1000;
    let offset = 0;
    const now = new Date();
    let cutoffIso: string | null = null;
    if (query.period !== 'all') {
      const daysMap: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, '180d': 180 };
      const days = daysMap[query.period] || 30;
      cutoffIso = new Date(now.getTime() - days * 86400000).toISOString();
    }

    const ordersByCustomer = new Map<
      string,
      { validOrders: number; totalSpentCents: number; firstOrderAt: string; lastOrderAt: string }
    >();

    while (true) {
      let q = this.db
        .from('orders')
        .select('customer_id, operational_status, total_cents, created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .neq('operational_status', 'canceled')
        .not('customer_id', 'is', null);

      if (cutoffIso) q = q.gte('created_at', cutoffIso);
      const { data, error } = await q.range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new BadRequestException('Erro ao segmentar clientes: ' + error.message);
      const rows = data ?? [];
      for (const ord of rows) {
        const cid = String(ord.customer_id);
        const curr = ordersByCustomer.get(cid) ?? {
          validOrders: 0,
          totalSpentCents: 0,
          firstOrderAt: ord.created_at,
          lastOrderAt: ord.created_at,
        };
        curr.validOrders += 1;
        curr.totalSpentCents += Number(ord.total_cents ?? 0);
        if (new Date(ord.created_at) < new Date(curr.firstOrderAt)) curr.firstOrderAt = ord.created_at;
        if (new Date(ord.created_at) > new Date(curr.lastOrderAt)) curr.lastOrderAt = ord.created_at;
        ordersByCustomer.set(cid, curr);
      }
      if (rows.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    const customerIds = Array.from(ordersByCustomer.keys());
    if (!customerIds.length) {
      return { items: [], total: 0, limit: query.limit, offset: query.offset };
    }

    const [customersRes, cbRes, ptsRes, rewardsRes] = await Promise.all([
      this.db.from('customers').select('id, name, phone').eq('tenant_id', tenantId).in('id', customerIds),
      this.db
        .from('cashback_transactions')
        .select('customer_id, remaining_cents, expires_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('type', 'earn')
        .gt('remaining_cents', 0),
      this.db
        .from('loyalty_points_transactions')
        .select('customer_id, remaining_points, expires_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('type', 'earn')
        .gt('remaining_points', 0),
      this.db
        .from('loyalty_rewards')
        .select('points_cost')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('active', true)
        .order('points_cost', { ascending: true })
        .limit(1),
    ]);

    const cbBalance = new Map<string, number>();
    for (const row of cbRes.data ?? []) {
      if (!row.expires_at || new Date(row.expires_at) > now) {
        cbBalance.set(row.customer_id, (cbBalance.get(row.customer_id) ?? 0) + Number(row.remaining_cents));
      }
    }

    const ptsBalance = new Map<string, number>();
    for (const row of ptsRes.data ?? []) {
      if (!row.expires_at || new Date(row.expires_at) > now) {
        ptsBalance.set(row.customer_id, (ptsBalance.get(row.customer_id) ?? 0) + Number(row.remaining_points));
      }
    }

    const minRewardCost = rewardsRes.data?.[0]?.points_cost ? Number(rewardsRes.data[0].points_cost) : 100;
    const inactiveCutoff = new Date(now.getTime() - query.inactiveDays * 86400000);

    let items = (customersRes.data ?? []).map((cust: any) => {
      const agg = ordersByCustomer.get(cust.id)!;
      const pts = ptsBalance.get(cust.id) ?? 0;
      const cb = cbBalance.get(cust.id) ?? 0;
      const daysSinceLastOrder = Math.floor((now.getTime() - new Date(agg.lastOrderAt).getTime()) / 86400000);
      return {
        customerId: String(cust.id),
        name: String(cust.name),
        phone: String(cust.phone ?? ''),
        validOrders: agg.validOrders,
        totalSpentCents: agg.totalSpentCents,
        avgTicketCents: agg.validOrders > 0 ? Math.round(agg.totalSpentCents / agg.validOrders) : 0,
        firstOrderAt: agg.firstOrderAt,
        lastOrderAt: agg.lastOrderAt,
        daysSinceLastOrder,
        cashbackBalanceCents: cb,
        pointsBalance: pts,
      };
    });

    if (query.search) {
      const term = query.search.toLowerCase();
      items = items.filter((c) => c.name.toLowerCase().includes(term) || c.phone.includes(term));
    }
    if (query.minOrders !== undefined) {
      items = items.filter((c) => c.validOrders >= query.minOrders!);
    }
    if (query.minSpentCents !== undefined) {
      items = items.filter((c) => c.totalSpentCents >= query.minSpentCents!);
    }

    switch (query.segment) {
      case 'new':
        items = items.filter((c) => c.validOrders === 1);
        break;
      case 'recurring':
        items = items.filter((c) => c.validOrders >= 2);
        break;
      case 'inactive':
        items = items.filter((c) => new Date(c.lastOrderAt) < inactiveCutoff);
        break;
      case 'top_frequency':
        items.sort((a, b) => b.validOrders - a.validOrders || b.totalSpentCents - a.totalSpentCents);
        break;
      case 'top_spend':
        items.sort((a, b) => b.totalSpentCents - a.totalSpentCents || b.validOrders - a.validOrders);
        break;
      case 'near_reward':
        items = items.filter((c) => c.pointsBalance >= Math.floor(minRewardCost * 0.7));
        items.sort((a, b) => b.pointsBalance - a.pointsBalance);
        break;
      default:
        items.sort((a, b) => new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime());
    }

    const total = items.length;
    const paged = items.slice(query.offset, query.offset + query.limit);
    return { items: paged, total, limit: query.limit, offset: query.offset };
  }

  async listCampaigns(tenantId: string, storeId: string) {
    const { data, error } = await this.db
      .from('marketing_campaigns')
      .select('*, coupons(code, name)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false });

    if (error) throw new InternalServerErrorException('Erro ao listar campanhas');

    return (data ?? []).map((c: any) => ({
      id: String(c.id),
      name: String(c.name),
      description: c.description ?? null,
      segmentType: c.segment_type,
      couponId: c.coupon_id ?? null,
      couponCode: c.coupons?.code ?? null,
      status: c.status,
      startsAt: c.starts_at ?? null,
      endsAt: c.ends_at ?? null,
      createdAt: String(c.created_at),
      updatedAt: String(c.updated_at),
    }));
  }

  async createCampaign(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateCampaignInput,
  ) {
    const { data, error } = await this.db
      .from('marketing_campaigns')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name.trim(),
        description: input.description ?? null,
        segment_type: input.segmentType ?? 'all',
        coupon_id: input.couponId ?? null,
        status: input.status ?? 'draft',
        starts_at: input.startsAt ?? null,
        ends_at: input.endsAt ?? null,
        created_by_user_id: actorId,
      })
      .select('*, coupons(code)')
      .single();

    if (error) throw new BadRequestException('Erro ao criar campanha: ' + error.message);
    await this.logAudit(tenantId, storeId, 'campaign', data.id, 'create', actorId, { name: data.name });

    return {
      id: String(data.id),
      name: String(data.name),
      description: data.description ?? null,
      segmentType: data.segment_type,
      couponId: data.coupon_id ?? null,
      couponCode: data.coupons?.code ?? null,
      status: data.status,
      startsAt: data.starts_at ?? null,
      endsAt: data.ends_at ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async updateCampaign(
    tenantId: string,
    storeId: string,
    campaignId: string,
    actorId: string,
    input: UpdateCampaignInput,
  ) {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.description !== undefined) patch.description = input.description;
    if (input.segmentType !== undefined) patch.segment_type = input.segmentType;
    if (input.couponId !== undefined) patch.coupon_id = input.couponId;
    if (input.status !== undefined) patch.status = input.status;
    if (input.startsAt !== undefined) patch.starts_at = input.startsAt;
    if (input.endsAt !== undefined) patch.ends_at = input.endsAt;

    const { data, error } = await this.db
      .from('marketing_campaigns')
      .update(patch)
      .eq('id', campaignId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .select('*, coupons(code)')
      .maybeSingle();

    if (error) throw new BadRequestException('Erro ao atualizar campanha: ' + error.message);
    if (!data) throw new NotFoundException('Campanha não encontrada nesta unidade.');

    await this.logAudit(tenantId, storeId, 'campaign', campaignId, 'update', actorId, patch);
    return {
      id: String(data.id),
      name: String(data.name),
      description: data.description ?? null,
      segmentType: data.segment_type,
      couponId: data.coupon_id ?? null,
      couponCode: data.coupons?.code ?? null,
      status: data.status,
      startsAt: data.starts_at ?? null,
      endsAt: data.ends_at ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async getOverview(tenantId: string, storeId: string): Promise<MarketingOverview> {
    const now = new Date();
    const [coupons, cbTxRes, ptsTxRes, campaignsRes, ordersRes] = await Promise.all([
      this.listCoupons(tenantId, storeId),
      this.db
        .from('cashback_transactions')
        .select('customer_id, type, remaining_cents, expires_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('loyalty_points_transactions')
        .select('customer_id, type, points')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
      this.db
        .from('marketing_campaigns')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('status', 'active'),
      this.db
        .from('orders')
        .select('customer_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .neq('operational_status', 'canceled')
        .not('customer_id', 'is', null)
        .limit(5000),
    ]);

    const participatingCustomers = new Set<string>();
    let availableCashbackCents = 0;
    for (const tx of cbTxRes.data ?? []) {
      participatingCustomers.add(tx.customer_id);
      if (tx.type === 'earn' && (!tx.expires_at || new Date(tx.expires_at) > now)) {
        availableCashbackCents += Number(tx.remaining_cents ?? 0);
      }
    }

    let totalPointsEarned = 0;
    let totalPointsRedeemed = 0;
    for (const tx of ptsTxRes.data ?? []) {
      participatingCustomers.add(tx.customer_id);
      if (tx.type === 'earn') totalPointsEarned += Number(tx.points ?? 0);
      else if (tx.type === 'redeem') totalPointsRedeemed += Number(tx.points ?? 0);
    }

    const orderCountMap = new Map<string, number>();
    for (const o of ordersRes.data ?? []) {
      orderCountMap.set(o.customer_id, (orderCountMap.get(o.customer_id) ?? 0) + 1);
    }
    let recurringCustomersCount = 0;
    for (const count of orderCountMap.values()) {
      if (count >= 2) recurringCustomersCount += 1;
    }

    return {
      activeCouponsCount: coupons.filter((c) => c.active).length,
      totalCouponRedemptions: coupons.reduce((sum, c) => sum + c.totalRedemptions, 0),
      totalDiscountGrantedCents: coupons.reduce((sum, c) => sum + c.totalDiscountGrantedCents, 0),
      participatingCustomersCount: participatingCustomers.size,
      availableCashbackCents,
      totalPointsEarned,
      totalPointsRedeemed,
      recurringCustomersCount,
      activeCampaignsCount: campaignsRes.count ?? 0,
      recentCoupons: coupons.slice(0, 5),
      capabilities: {
        publicCashbackRedeemEnabled: false,
        publicCashbackRedeemNote:
          'O resgate de cashback e pontos no checkout público exige autenticação verificada do cliente; atualmente o resgate está habilitado com segurança no PDV por operador autorizado.',
      },
    };
  }

  async accrueOrderLoyalty(tenantId: string, storeId: string, orderId: string, actorId: string | null) {
    const { data, error } = await this.db.rpc('accrue_order_loyalty', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorId,
    });
    if (error) {
      throw new InternalServerErrorException('Falha ao creditar fidelidade do pedido: ' + error.message);
    }
    return data;
  }

  async reverseOrderLoyalty(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorId: string | null,
    reason?: string,
  ) {
    const { data, error } = await this.db.rpc('reverse_order_loyalty', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_order_id: orderId,
      p_actor_id: actorId,
      p_reason: reason ?? null,
    });
    if (error) {
      throw new InternalServerErrorException('Falha ao estornar fidelidade do pedido: ' + error.message);
    }
    return data;
  }
}

