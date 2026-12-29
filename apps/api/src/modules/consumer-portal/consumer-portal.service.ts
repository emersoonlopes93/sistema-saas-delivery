import { pizzaHistoricalDescription } from '@saas/contracts';
import { pizzaSelectionSchema, type PizzaSnapshot } from '@saas/contracts';
import { PizzasService } from '../catalog/pizzas.service.js';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  normalizeBrazilianMobileDigits,
  parseComboCompositionSnapshot,
  type AuthenticatedCheckoutInput,
  type ClaimGuestOrderInput,
  type ConsumerAddressInput,
  type ConsumerAfterSalesCreateInput,
  type ConsumerProfileUpdateInput,
  type ConsumerReviewInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { CombosService } from '../catalog/combos.service.js';
import { PublicCatalogService } from '../catalog/public-catalog.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { ConsumerAuthService } from './consumer-auth.service.js';
import { OrdersService } from '../orders/orders.service.js';

@Injectable()
export class ConsumerPortalService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly publicCatalog: PublicCatalogService,
    private readonly catalog: CatalogService,
    private readonly ordersService: OrdersService,
    @Optional() @Inject(MarketingService) private readonly marketing?: MarketingService,
    @Optional() @Inject(EntitlementsService) private readonly entitlements?: EntitlementsService,
    @Optional() @Inject(CombosService) private readonly combos?: CombosService,
    @Optional() @Inject(PizzasService) private readonly pizzas?: PizzasService,
    @Optional() @Inject(ConsumerAuthService) private readonly consumerAuth?: ConsumerAuthService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private mapProfile(row: Record<string, any>) {
    return {
      id: String(row.id),
      fullName: row.full_name ? String(row.full_name) : null,
      email: row.email ? String(row.email) : null,
      phone: row.phone ? String(row.phone) : null,
      phoneVerified: Boolean(row.phone_verified),
      emailVerified: Boolean(row.email_verified),
      marketingOptIn: Boolean(row.marketing_opt_in),
      whatsappOptIn: Boolean(row.whatsapp_opt_in),
      pushOptIn: Boolean(row.push_opt_in),
      privacyAcceptedAt: row.privacy_accepted_at ? String(row.privacy_accepted_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapAddress(row: Record<string, any>) {
    return {
      id: String(row.id),
      label: String(row.label),
      zipCode: String(row.zip_code),
      street: String(row.street),
      number: String(row.number),
      complement: row.complement ? String(row.complement) : null,
      neighborhood: String(row.neighborhood),
      city: String(row.city),
      state: String(row.state),
      reference: row.reference ? String(row.reference) : null,
      isDefault: Boolean(row.is_default),
      updatedAt: String(row.updated_at),
    };
  }

  async getMe(consumerId: string) {
    const { data, error } = await this.db
      .from('consumer_accounts')
      .select('*')
      .eq('id', consumerId)
      .eq('status', 'active')
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível consultar perfil.');
    if (!data) throw new NotFoundException('Perfil não encontrado.');
    return this.mapProfile(data);
  }

  async updateMe(consumerId: string, input: ConsumerProfileUpdateInput) {
    const { data: current, error: curErr } = await this.db
      .from('consumer_accounts')
      .select('id, phone_verified, verified_phone')
      .eq('id', consumerId)
      .eq('status', 'active')
      .maybeSingle();

    if (curErr) throw new InternalServerErrorException('Não foi possível consultar perfil.');
    if (!current) throw new NotFoundException('Perfil não encontrado.');

    const patch: Record<string, unknown> = {};
    if (input.fullName !== undefined) patch.full_name = input.fullName;
    if (input.phone !== undefined) {
      if (current.phone_verified) {
        const requestedMobile = input.phone ? normalizeBrazilianMobileDigits(input.phone) : null;
        if (!requestedMobile || requestedMobile !== current.verified_phone) {
          throw new BadRequestException(
            'Para alterar ou remover seu celular verificado, utilize a verificação por código via WhatsApp.',
          );
        }
        // Identical to verified_phone; do not include in generic profile patch.
      } else {
        patch.phone = input.phone;
      }
    }
    if (input.marketingOptIn !== undefined) patch.marketing_opt_in = input.marketingOptIn;
    if (input.whatsappOptIn !== undefined) patch.whatsapp_opt_in = input.whatsappOptIn;
    if (input.pushOptIn !== undefined) patch.push_opt_in = input.pushOptIn;

    if (Object.keys(patch).length === 0) {
      return this.getMe(consumerId);
    }

    const { data, error } = await this.db
      .from('consumer_accounts')
      .update(patch)
      .eq('id', consumerId)
      .eq('status', 'active')
      .select('*')
      .maybeSingle();

    if (error?.message?.includes('phone_verification_forbidden')) {
      throw new BadRequestException(
        'Para alterar ou remover seu celular verificado, utilize a verificação por código via WhatsApp.',
      );
    }
    if (error) throw new InternalServerErrorException('Não foi possível atualizar perfil.');
    if (!data) throw new NotFoundException('Perfil não encontrado.');
    return this.mapProfile(data);
  }

  async listAddresses(consumerId: string) {
    const { data, error } = await this.db
      .from('consumer_addresses')
      .select('*')
      .eq('consumer_account_id', consumerId)
      .order('is_default', { ascending: false })
      .order('updated_at', { ascending: false });

    if (error) throw new InternalServerErrorException('Não foi possível listar endereços.');
    return { items: (data ?? []).map((row: any) => this.mapAddress(row)) };
  }

  async saveAddress(consumerId: string, addressId: string | null, input: ConsumerAddressInput) {
    const { data, error } = await this.db.rpc('upsert_consumer_address_atomic', {
      p_consumer_account_id: consumerId,
      p_address_id: addressId,
      p_label: input.label,
      p_zip_code: input.zipCode,
      p_street: input.street,
      p_number: input.number,
      p_complement: input.complement ?? null,
      p_neighborhood: input.neighborhood,
      p_city: input.city,
      p_state: input.state,
      p_reference: input.reference ?? null,
      p_is_default: Boolean(input.isDefault),
    });

    if (error?.message?.includes('address_not_found')) {
      throw new NotFoundException('Endereço não encontrado.');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível salvar o endereço.');
    }
    return this.mapAddress(data);
  }

  async deleteAddress(consumerId: string, addressId: string) {
    const { data, error } = await this.db
      .from('consumer_addresses')
      .delete()
      .eq('id', addressId)
      .eq('consumer_account_id', consumerId)
      .select('id')
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível remover o endereço.');
    if (!data) throw new NotFoundException('Endereço não encontrado.');
    return { deleted: true, id: String(data.id) };
  }

  async getStoreOverview(consumerId: string, tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const [profile, ordersRes, favRes, benefits] = await Promise.all([
      this.getMe(consumerId),
      this.db
        .from('orders')
        .select('id, operational_status')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('consumer_account_id', consumerId),
      this.db
        .from('consumer_favorites')
        .select('id', { count: 'exact', head: true })
        .eq('consumer_account_id', consumerId)
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id),
      this.getBenefits(consumerId, tenantSlug, storeSlug),
    ]);

    const activeStatuses = new Set(['pending', 'accepted', 'preparing', 'ready', 'dispatched']);
    const orderRows = ordersRes.data ?? [];
    const activeOrdersCount = orderRows.filter((o: any) => activeStatuses.has(o.operational_status)).length;

    return {
      profile,
      store: { id: store.id, name: store.name, businessName: tenant.name },
      counts: {
        totalOrders: orderRows.length,
        activeOrders: activeOrdersCount,
        favorites: favRes.count ?? 0,
        availableCoupons: benefits.coupons.length,
      },
      benefitsSummary: {
        enabled: benefits.enabled,
        cashbackBalanceCents: benefits.cashback.balanceCents,
        pointsBalance: benefits.loyalty.pointsBalance,
      },
    };
  }

  async listFavorites(consumerId: string, tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data: favs, error } = await this.db
      .from('consumer_favorites')
      .select('id, product_id, created_at')
      .eq('consumer_account_id', consumerId)
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .order('created_at', { ascending: false });

    if (error) throw new InternalServerErrorException('Não foi possível listar favoritos.');
    const productIds = (favs ?? []).map((f: any) => f.product_id);
    if (!productIds.length) return { items: [] };

    const [productsRes, availRes] = await Promise.all([
      this.db
        .from('catalog_products')
        .select('id, name, description, category_id, status, product_kind, image_path')
        .eq('tenant_id', tenant.id)
        .in('id', productIds),
      this.db
        .from('catalog_store_variants')
        .select('product_id, variant_id, price_override_cents')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('available', true)
        .in('product_id', productIds),
    ]);

    const variantIds = (availRes.data ?? []).map((a: any) => a.variant_id);
    const variantsRes = variantIds.length
      ? await this.db
          .from('catalog_variants')
          .select('id, product_id, price_cents')
          .eq('tenant_id', tenant.id)
          .eq('active', true)
          .in('id', variantIds)
      : { data: [], error: null };

    const pricesByProduct = new Map<string, number[]>();
    const variantById = new Map((variantsRes.data ?? []).map((v: any) => [v.id, v] as const));
    for (const a of availRes.data ?? []) {
      const v: any = variantById.get(a.variant_id);
      if (!v || v.product_id !== a.product_id) continue;
      const list = pricesByProduct.get(a.product_id) ?? [];
      list.push(a.price_override_cents ?? v.price_cents);
      pricesByProduct.set(a.product_id, list);
    }

    const productsMap = new Map((productsRes.data ?? []).map((p: any) => [p.id, p] as const));
    const imagePaths = (productsRes.data ?? [])
      .filter((p: any) => p.image_path?.startsWith(`${tenant.id}/${p.id}/`))
      .map((p: any) => p.image_path as string);
    const signedMap = new Map<string, string>();
    if (imagePaths.length) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls(imagePaths, 600);
      if (!batch.error) {
        for (const item of batch.data ?? []) {
          if (!item.error && item.path && item.signedUrl) signedMap.set(item.path, item.signedUrl);
        }
      }
    }

    const hasComboFavorites = (productsRes.data ?? []).some((p: any) => p.product_kind === 'combo');
    const pizzaFavorites=(productsRes.data??[]).some((p:any)=>p.product_kind==='pizza')&&this.pizzas
      ? await this.pizzas.publicMenu(tenant.id,store.id):[];
    const pizzaSummaryMap=new Map(pizzaFavorites.map((p)=>[p.id,p]));
    const comboSummaryMap = new Map<string, any>();
    if (hasComboFavorites) {
      const summaryRes = await this.db.rpc('combo_storefront_summary', { p_tenant_id: tenant.id, p_store_id: store.id });
      if (!summaryRes.error) {
        for (const s of (summaryRes.data as any[]) ?? []) {
          comboSummaryMap.set(String(s.productId), s);
        }
      }
    }

    const items = (favs ?? [])
      .map((fav: any) => {
        const p: any = productsMap.get(fav.product_id);
        if (!p) return null;
        if(p.product_kind==='pizza'){
          const pizza=pizzaSummaryMap.get(p.id);
          return {favoriteId:String(fav.id),productId:String(p.id),productKind:'pizza' as const,name:String(p.name),description:p.description??null,
            available:!!pizza,minPriceCents:pizza?.minPriceCents??null,imageUrl:p.image_path?signedMap.get(p.image_path)??null:null,addedAt:String(fav.created_at)};
        }
        if (p.product_kind === 'combo') {
          const cs = comboSummaryMap.get(String(p.id));
          return {
            favoriteId: String(fav.id),
            productId: String(p.id),
            productKind: 'combo' as const,
            comboVersion: cs ? Number(cs.version) : null,
            savingsCents: cs ? Number(cs.savingsCents ?? 0) : 0,
            name: String(p.name),
            description: p.description ?? null,
            available: Boolean(cs),
            minPriceCents: cs ? Number(cs.minPriceCents) : null,
            imageUrl: p.image_path ? signedMap.get(p.image_path) ?? null : null,
            addedAt: String(fav.created_at),
          };
        }
        const prices = pricesByProduct.get(p.id) ?? [];
        const available = p.status === 'active' && prices.length > 0;
        return {
          favoriteId: String(fav.id),
          productId: String(p.id),
          name: String(p.name),
          description: p.description ?? null,
          available,
          minPriceCents: prices.length ? Math.min(...prices) : null,
          imageUrl: p.image_path ? signedMap.get(p.image_path) ?? null : null,
          addedAt: String(fav.created_at),
        };
      })
      .filter(Boolean);

    return { items };
  }

  async addFavorite(consumerId: string, tenantSlug: string, storeSlug: string, productId: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data: prod, error: prodErr } = await this.db
      .from('catalog_products')
      .select('id, status, product_kind')
      .eq('tenant_id', tenant.id)
      .eq('id', productId)
      .maybeSingle();

    if (prodErr) throw new InternalServerErrorException('Erro ao validar produto.');
    if (!prod) throw new NotFoundException('Produto não encontrado nesta loja.');
    if (prod.product_kind === 'pizza') {
      if(!(await this.pizzas?.publicMenu(tenant.id,store.id,productId))?.length)throw new NotFoundException('Pizza indisponível nesta loja.');
    } else if (prod.product_kind === 'combo') {
      const def = await this.db
        .from('catalog_combo_definitions')
        .select('status')
        .eq('tenant_id', tenant.id)
        .eq('product_id', productId)
        .maybeSingle();
      if (def.error) throw new InternalServerErrorException('Erro ao validar combo.');
      if (!def.data || def.data.status !== 'published') {
        throw new NotFoundException('Produto não encontrado nesta loja.');
      }
    } else if (prod.status !== 'active') {
      throw new NotFoundException('Produto não encontrado nesta loja.');
    }

    const { error } = await this.db.from('consumer_favorites').upsert(
      {
        consumer_account_id: consumerId,
        tenant_id: tenant.id,
        store_id: store.id,
        product_id: productId,
      },
      { onConflict: 'consumer_account_id,tenant_id,store_id,product_id', ignoreDuplicates: true },
    );

    if (error) throw new InternalServerErrorException('Não foi possível favoritar o produto.');
    return { favorited: true, productId };
  }

  async removeFavorite(consumerId: string, tenantSlug: string, storeSlug: string, productId: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    await this.db
      .from('consumer_favorites')
      .delete()
      .eq('consumer_account_id', consumerId)
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('product_id', productId);
    return { favorited: false, productId };
  }

  async listOrders(consumerId: string, tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data, error } = await this.db
      .from('orders')
      .select(
        'id, public_token, order_number, fulfillment_type, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, coupon_code, cashback_redeemed_cents, points_redeemed, payment_method, payment_status, operational_status, created_at, updated_at, order_items(id, product_name, variant_name, quantity, total_cents, item_kind, combo_version, composition_snapshot)',
      )
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('consumer_account_id', consumerId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw new InternalServerErrorException('Não foi possível carregar pedidos.');
    const orderIds = (data ?? []).map((o: any) => o.id);

    const [reviewsRes, afterSalesRes] = orderIds.length
      ? await Promise.all([
          this.db
            .from('consumer_order_reviews')
            .select('order_id, rating, comment, created_at')
            .eq('consumer_account_id', consumerId)
            .in('order_id', orderIds),
          this.db
            .from('consumer_after_sales_requests')
            .select('order_id, request_type, status')
            .eq('consumer_account_id', consumerId)
            .in('order_id', orderIds),
        ])
      : [{ data: [] }, { data: [] }];

    const reviewsMap = new Map((reviewsRes.data ?? []).map((r: any) => [r.order_id, r] as const));
    const afterSalesByOrder = new Map<string, any[]>();
    for (const req of afterSalesRes.data ?? []) {
      const list = afterSalesByOrder.get(req.order_id) ?? [];
      list.push(req);
      afterSalesByOrder.set(req.order_id, list);
    }

    const activeStatuses = new Set(['pending', 'accepted', 'preparing', 'ready', 'dispatched']);
    const items = (data ?? []).map((row: any) => {
      const review: any = reviewsMap.get(row.id) ?? null;
      const requests = afterSalesByOrder.get(row.id) ?? [];
      return {
        id: String(row.id),
        publicToken: String(row.public_token),
        orderNumber: Number(row.order_number),
        fulfillmentType: row.fulfillment_type,
        subtotalCents: Number(row.subtotal_cents),
        deliveryFeeCents: Number(row.delivery_fee_cents),
        discountCents: Number(row.discount_cents),
        totalCents: Number(row.total_cents),
        couponCode: row.coupon_code ?? null,
        cashbackRedeemedCents: Number(row.cashback_redeemed_cents ?? 0),
        pointsRedeemed: Number(row.points_redeemed ?? 0),
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        operationalStatus: row.operational_status,
        isActive: activeStatuses.has(row.operational_status),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        items: (row.order_items ?? []).map((it: any) => {
          const parsedCombo =
            it.item_kind === 'combo' ? parseComboCompositionSnapshot(it.composition_snapshot) : null;
          return {
            id: String(it.id),
            productName: String(it.product_name),
            variantName: it.item_kind==='pizza'?pizzaHistoricalDescription(it.composition_snapshot):String(it.variant_name),
            quantity: Number(it.quantity),
            totalCents: Number(it.total_cents),
            ...(parsedCombo
              ? {
                  itemKind: 'combo' as const,
                  comboVersion: it.combo_version != null ? Number(it.combo_version) : parsedCombo.comboVersion,
                  comboComponents: parsedCombo.components.map((c) => ({
                    groupName: c.groupName,
                    productName: c.productName,
                    variantName: c.variantName,
                    modifiers: c.modifiers.map((m) => ({ optionName: m.optionName, quantity: m.quantity })),
                  })),
                }
              : {}),
          };
        }),
        review: review
          ? { rating: Number(review.rating), comment: review.comment ?? null, createdAt: String(review.created_at) }
          : null,
        hasOpenCancellationRequest: requests.some(
          (r) => r.request_type === 'cancellation_request' && (r.status === 'open' || r.status === 'in_review'),
        ),
      };
    });

    return {
      activeOrders: items.filter((o) => o.isActive),
      historyOrders: items.filter((o) => !o.isActive),
      items,
    };
  }

  async getOrderDetail(consumerId: string, tenantSlug: string, storeSlug: string, orderId: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data: order, error } = await this.db
      .from('orders')
      .select(
        'id, public_token, order_number, fulfillment_type, delivery_zone_name, delivery_address, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, coupon_code, cashback_redeemed_cents, points_redeemed, promotion_snapshot, payment_method, payment_status, operational_status, change_for_cents, notes, created_at, updated_at, order_items(id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents, item_kind, combo_version, composition_snapshot, order_item_modifiers(option_name, quantity, total_cents)), order_status_history(previous_status, new_status, reason, created_at)',
      )
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('id', orderId)
      .eq('consumer_account_id', consumerId)
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível consultar o pedido.');
    if (!order) throw new NotFoundException('Pedido não encontrado.');

    const [chargesRes, paymentEventsRes, reviewRes, afterSalesRes] = await Promise.all([
      this.db
        .from('payment_charges')
        .select('id, provider_code, status, gross_cents, refunded_cents, confirmed_at, refunded_at, expires_at, qr_code, qr_code_base64, ticket_url, created_at')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('order_id', orderId)
        .order('created_at', { ascending: false })
        .limit(5),
      this.db
        .from('payment_events')
        .select('id, action, method, amount_cents, change_cents, proof_reference, created_at')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('order_id', orderId)
        .order('created_at', { ascending: false })
        .limit(10),
      this.db
        .from('consumer_order_reviews')
        .select('id, rating, comment, created_at')
        .eq('order_id', orderId)
        .eq('consumer_account_id', consumerId)
        .maybeSingle(),
      this.db
        .from('consumer_after_sales_requests')
        .select('id, request_type, subject, message, status, merchant_response, resolved_at, created_at, updated_at')
        .eq('order_id', orderId)
        .eq('consumer_account_id', consumerId)
        .order('created_at', { ascending: false }),
    ]);

    const latestCharge = chargesRes.data?.[0] ?? null;
    let refundOperations: any[] = [];
    if (latestCharge?.id) {
      const refundsRes = await this.db
        .from('payment_refund_operations')
        .select('id, amount_cents, status, created_at')
        .eq('tenant_id', tenant.id)
        .eq('charge_id', latestCharge.id)
        .order('created_at', { ascending: false });
      refundOperations = (refundsRes.data ?? []).map((r: any) => ({
        id: String(r.id),
        amountCents: Number(r.amount_cents),
        status: String(r.status),
        createdAt: String(r.created_at),
      }));
    }

    const totalRefundedCents = Math.max(
      Number(latestCharge?.refunded_cents ?? 0),
      (paymentEventsRes.data ?? [])
        .filter((e: any) => e.action === 'refund')
        .reduce((acc: number, e: any) => acc + Number(e.amount_cents ?? 0), 0),
    );

    const proofReferences = (paymentEventsRes.data ?? [])
      .map((e: any) => e.proof_reference)
      .filter((ref: unknown): ref is string => typeof ref === 'string' && ref.trim().length > 0);

    return {
      id: String(order.id),
      publicToken: String(order.public_token),
      orderNumber: Number(order.order_number),
      storeName: store.name,
      businessName: tenant.name,
      fulfillmentType: order.fulfillment_type,
      deliveryZoneName: order.delivery_zone_name ?? null,
      deliveryAddress: order.delivery_address ?? null,
      subtotalCents: Number(order.subtotal_cents),
      deliveryFeeCents: Number(order.delivery_fee_cents),
      discountCents: Number(order.discount_cents),
      totalCents: Number(order.total_cents),
      couponCode: order.coupon_code ?? null,
      cashbackRedeemedCents: Number(order.cashback_redeemed_cents ?? 0),
      pointsRedeemed: Number(order.points_redeemed ?? 0),
      paymentMethod: order.payment_method,
      paymentStatus: order.payment_status,
      operationalStatus: order.operational_status,
      changeForCents: order.change_for_cents ?? null,
      notes: order.notes ?? null,
      createdAt: String(order.created_at),
      updatedAt: String(order.updated_at),
      items: (order.order_items ?? []).map((it: any) => {
        const parsedCombo =
          it.item_kind === 'combo' ? parseComboCompositionSnapshot(it.composition_snapshot) : null;
        return {
          id: String(it.id),
          productId: it.product_id ?? null,
          productName: String(it.product_name),
          variantId: it.variant_id ?? null,
          variantName: it.item_kind==='pizza'?pizzaHistoricalDescription(it.composition_snapshot):String(it.variant_name),
          quantity: Number(it.quantity),
          unitPriceCents: Number(it.unit_price_cents),
          extrasCents: Number(it.extras_cents),
          totalCents: Number(it.total_cents),
          ...(parsedCombo
            ? {
                itemKind: 'combo' as const,
                comboVersion: it.combo_version != null ? Number(it.combo_version) : parsedCombo.comboVersion,
                comboComponents: parsedCombo.components.map((c) => ({
                  groupName: c.groupName,
                  productName: c.productName,
                  variantName: c.variantName,
                  modifiers: c.modifiers.map((m) => ({ optionName: m.optionName, quantity: m.quantity })),
                })),
              }
            : {}),
          modifiers: (it.order_item_modifiers ?? []).map((m: any) => ({
            optionName: String(m.option_name),
            quantity: Number(m.quantity),
            totalCents: Number(m.total_cents),
          })),
        };
      }),
      statusHistory: (order.order_status_history ?? []).map((h: any) => ({
        previousStatus: h.previous_status ?? null,
        newStatus: h.new_status,
        reason: h.new_status === 'canceled' ? (h.reason ?? null) : null,
        createdAt: String(h.created_at),
      })),
      financial: {
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status,
        refundedCents: totalRefundedCents,
        onlineCharge: latestCharge
          ? {
              id: String(latestCharge.id),
              providerCode: String(latestCharge.provider_code),
              status: String(latestCharge.status),
              grossCents: Number(latestCharge.gross_cents),
              refundedCents: Number(latestCharge.refunded_cents ?? 0),
              confirmedAt: latestCharge.confirmed_at ?? null,
              refundedAt: latestCharge.refunded_at ?? null,
              expiresAt: latestCharge.expires_at ?? null,
              qrCodePayload: latestCharge.status === 'pending' ? (latestCharge.qr_code ?? null) : null,
              qrCodeBase64: latestCharge.status === 'pending' ? (latestCharge.qr_code_base64 ?? null) : null,
              ticketUrl: latestCharge.ticket_url ?? null,
            }
          : null,
        refundOperations,
        nonFiscalReceipt: {
          available: order.payment_status === 'paid' || order.payment_status === 'refunded',
          isFiscalDocument: false,
          legalNote: 'Comprovante interno de pedido — documento sem valor fiscal.',
          proofReferences,
          confirmedAt: latestCharge?.confirmed_at ?? paymentEventsRes.data?.find((e: any) => e.action === 'confirm')?.created_at ?? null,
        },
      },
      review: reviewRes.data
        ? {
            id: String(reviewRes.data.id),
            rating: Number(reviewRes.data.rating),
            comment: reviewRes.data.comment ?? null,
            createdAt: String(reviewRes.data.created_at),
          }
        : null,
      canReview: order.operational_status === 'delivered' && !reviewRes.data,
      afterSalesRequests: (afterSalesRes.data ?? []).map((r: any) => ({
        id: String(r.id),
        requestType: String(r.request_type),
        subject: String(r.subject),
        message: String(r.message),
        status: String(r.status),
        merchantResponse: r.merchant_response ?? null,
        resolvedAt: r.resolved_at ?? null,
        createdAt: String(r.created_at),
      })),
    };
  }

  async claimGuestOrder(consumerId: string, tenantSlug: string, storeSlug: string, input: ClaimGuestOrderInput) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);

    if (input.claimProof) {
      if (!this.consumerAuth) {
        throw new BadRequestException('Não foi possível validar a prova de titularidade.');
      }
      const verified = this.consumerAuth.verifyGuestClaimProof(input.claimProof, {
        publicToken: input.publicToken,
        tenantId: tenant.id,
        storeId: store.id,
      });
      if (!verified) {
        throw new BadRequestException('Prova de titularidade inválida ou expirada.');
      }
      const { data, error } = await this.db.rpc('claim_guest_order_verified_phone_atomic', {
        p_consumer_account_id: consumerId,
        p_tenant_id: tenant.id,
        p_store_id: store.id,
        p_public_token: input.publicToken,
        p_order_id: verified.orderId,
      });
      if (error?.message?.includes('order_claim_rejected')) {
        throw new BadRequestException('Não foi possível confirmar a titularidade deste pedido nesta loja.');
      }
      if (error) {
        throw new InternalServerErrorException('Não foi possível vincular o pedido à sua conta.');
      }
      return data;
    }

    const { data, error } = await this.db.rpc('claim_guest_order_atomic', {
      p_consumer_account_id: consumerId,
      p_tenant_id: tenant.id,
      p_store_id: store.id,
      p_public_token: input.publicToken,
      p_confirm_phone: input.confirmPhone ?? '',
    });

    if (
      error?.message?.includes('order_claim_rejected') ||
      error?.message?.includes('order_not_found') ||
      error?.message?.includes('order_already_claimed') ||
      error?.message?.includes('order_claim_verification_failed')
    ) {
      throw new BadRequestException('Não foi possível confirmar a titularidade deste pedido nesta loja.');
    }
    if (error?.message?.includes('consumer_email_not_verified')) {
      throw new BadRequestException('Confirme seu e-mail antes de vincular um pedido à sua conta.');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível vincular o pedido à sua conta.');
    }
    return data;
  }

  async rebuyOrder(consumerId: string, tenantSlug: string, storeSlug: string, orderId: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data: order, error } = await this.db
      .from('orders')
      .select('id, order_items(id, product_id, product_name, variant_id, variant_name, quantity, total_cents, notes, item_kind, combo_version, composition_snapshot, order_item_modifiers(option_id, option_name, quantity))')
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('id', orderId)
      .eq('consumer_account_id', consumerId)
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Não foi possível consultar pedido para recompra.');
    if (!order) throw new NotFoundException('Pedido não encontrado.');

    const items: Array<{
      key: string;
      itemKind?: 'simple' | 'combo' | 'pizza';
      pizza?: import('@saas/contracts').PizzaSelection;
      notes?: string;
      componentsSummary?: string[];
      productId: string;
      name: string;
      variantId: string;
      variantName: string;
      selections: { optionId: string; quantity: number; name: string }[];
      combo?: { comboVersion: number; picks: Array<{ groupId: string; itemId: string; selections: { optionId: string; quantity: number }[] }> };
      comboComponents?: any[];
      quantity: number;
      price: number;
      previousUnitTotalCents: number;
      priceChanged: boolean;
      valid: boolean;
    }> = [];
    const unavailableItems: Array<{
      productName: string;
      variantName: string;
      reason: string;
      productKind?: 'simple' | 'combo';
      productId?: string | null;
      reconfigurable?: boolean;
    }> = [];

    for (const item of (order.order_items ?? []) as any[]) {
      if(item.item_kind==='pizza') {
        try {
          if(!this.pizzas||!item.product_id)throw new Error('pizza_unavailable');
          const snap=item.composition_snapshot as PizzaSnapshot;
          const live=(await this.pizzas.publicMenu(tenant.id,store.id,item.product_id))[0];
          if(!live)throw new Error('pizza_unavailable');
          const selection=pizzaSelectionSchema.parse({pizzaVersion:live.version,sizeId:snap.sizeId,parts:snap.parts,
            flavorIds:snap.flavors.flatMap((f)=>Array.from({length:f.numerator*snap.parts/f.denominator},()=>f.flavorId)),
            selections:snap.modifiers.map((m)=>({optionId:m.optionId,quantity:m.quantity}))});
          const priced=await this.pizzas.quote(tenant.id,store.id,item.product_id,selection);
          const quantity=Math.max(1,Math.min(50,Number(item.quantity)));
          const previous=Math.round(Number(item.total_cents)/quantity);
          const notes=String(item.notes??'');
          items.push({key:JSON.stringify(['pizza',live.id,priced.compositionHash,notes]),itemKind:'pizza',pizza:selection,notes,
            productId:live.id,name:live.name,variantId:priced.variantId,variantName:priced.sizeName,
            componentsSummary:[pizzaHistoricalDescription(priced)],selections:[],quantity,price:priced.unitTotalCents,
            previousUnitTotalCents:previous,priceChanged:previous!==priced.unitTotalCents,valid:true});
        } catch {
          unavailableItems.push({productName:String(item.product_name),variantName:String(item.variant_name),
            productId:item.product_id,reason:'Esta pizza precisa ser reconfigurada no cardápio. Tamanho, sabores ou complementos foram alterados.',reconfigurable:false});
        }
        continue;
      }
      if (item.item_kind === 'combo') {
        const parsedSnap = parseComboCompositionSnapshot(item.composition_snapshot);
        if (!parsedSnap || !item.product_id) {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            productKind: 'combo',
            productId: item.product_id ? String(item.product_id) : null,
            reconfigurable: false,
            reason: 'Composição histórica do combo indisponível.',
          });
          continue;
        }
        if (!this.combos) {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            productKind: 'combo',
            productId: String(item.product_id),
            reconfigurable: false,
            reason: 'Configurador de combos indisponível no momento.',
          });
          continue;
        }

        let liveDetail: Awaited<ReturnType<CombosService['getPublicDetail']>>;
        try {
          liveDetail = await this.combos.getPublicDetail(tenant.id, store.id, String(item.product_id));
        } catch {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            productKind: 'combo',
            productId: String(item.product_id),
            reconfigurable: false,
            reason: 'Combo indisponível ou fora do período de venda nesta unidade.',
          });
          continue;
        }

        const prevQty = Math.max(1, Number(item.quantity));
        const previousUnitTotalCents = Math.round(Number(item.total_cents) / prevQty);
        const snapVersion = item.combo_version != null ? Number(item.combo_version) : parsedSnap.comboVersion;
        let picks: Array<{ groupId: string; itemId: string; selections: { optionId: string; quantity: number }[] }> | null = null;

        if (liveDetail.version === snapVersion) {
          picks = parsedSnap.components.map((c) => ({
            groupId: c.groupId,
            itemId: c.itemId,
            selections: c.modifiers.map((m) => ({ optionId: m.optionId, quantity: m.quantity })),
          }));
        } else {
          // Tentativa estrita sem substituição silenciosa: casa apenas se grupos e variantes forem equivalentes 1:1.
          const mapped: Array<{ groupId: string; itemId: string; selections: { optionId: string; quantity: number }[] }> = [];
          let exactMatch = true;
          for (const c of parsedSnap.components) {
            const matchingGroups = liveDetail.groups.filter((g) => g.name === c.groupName);
            if (matchingGroups.length !== 1) {
              exactMatch = false;
              break;
            }
            const targetGroup = matchingGroups[0]!;
            const matchingItem = targetGroup.items.find(
              (gi) => gi.componentProductId === c.productId && gi.componentVariantId === c.variantId && gi.available,
            );
            if (!matchingItem) {
              exactMatch = false;
              break;
            }
            mapped.push({
              groupId: targetGroup.id,
              itemId: matchingItem.id,
              selections: c.modifiers.map((m) => ({ optionId: m.optionId, quantity: m.quantity })),
            });
          }
          if (exactMatch) picks = mapped;
        }

        if (!picks) {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            productKind: 'combo',
            productId: liveDetail.id,
            reconfigurable: true,
            reason: 'A composição deste combo foi atualizada. Reconfigure o combo para adicionar ao carrinho.',
          });
          continue;
        }

        try {
          const quote = await this.combos.quote(tenant.id, store.id, {
            comboProductId: liveDetail.id,
            comboVersion: liveDetail.version,
            picks,
          });
          const livePrice = Number(quote.unitTotalCents);
          items.push({
            key: `combo:${liveDetail.id}:${liveDetail.version}:${String(quote.compositionHash)}`,
            itemKind: 'combo',
            productId: liveDetail.id,
            name: liveDetail.name,
            variantId: liveDetail.comboVariantId,
            variantName: String(quote.comboVariantName ?? item.variant_name),
            selections: [],
            combo: { comboVersion: liveDetail.version, picks },
            comboComponents: Array.isArray(quote.components) ? quote.components : [],
            quantity: prevQty,
            price: livePrice,
            previousUnitTotalCents,
            priceChanged: livePrice !== previousUnitTotalCents,
            valid: true,
          });
        } catch {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            productKind: 'combo',
            productId: liveDetail.id,
            reconfigurable: true,
            reason: 'Um ou mais componentes ou complementos deste combo mudaram ou estão indisponíveis. Reconfigure para continuar.',
          });
        }
        continue;
      }

      if (!item.product_id || !item.variant_id) {
        unavailableItems.push({
          productName: String(item.product_name),
          variantName: String(item.variant_name),
          reason: 'Item legado ou sem referência no catálogo atual.',
        });
        continue;
      }

      try {
        const liveProduct = await this.publicCatalog.product(tenantSlug, storeSlug, String(item.product_id));
        const liveVariant = liveProduct.variants.find((v) => v.id === String(item.variant_id));
        if (!liveVariant) {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            reason: 'Variação indisponível no momento.',
          });
          continue;
        }

        const liveOptionsById = new Map<string, { id: string; name: string }>();
        for (const g of liveProduct.groups) {
          for (const o of g.options) {
            liveOptionsById.set(o.id, { id: o.id, name: o.name });
          }
        }

        const rawMods = Array.isArray(item.order_item_modifiers) ? item.order_item_modifiers : [];
        const selections: { optionId: string; quantity: number; name: string }[] = [];
        let missingMod = false;
        for (const m of rawMods) {
          const liveOpt = m.option_id ? liveOptionsById.get(String(m.option_id)) : undefined;
          if (!liveOpt) {
            missingMod = true;
            break;
          }
          selections.push({
            optionId: liveOpt.id,
            quantity: Number(m.quantity),
            name: liveOpt.name,
          });
        }
        if (missingMod) {
          unavailableItems.push({
            productName: String(item.product_name),
            variantName: String(item.variant_name),
            reason: 'Um ou mais complementos não estão mais disponíveis.',
          });
          continue;
        }

        const quote = await this.catalog.price(
          tenant.id,
          store.id,
          liveProduct.id,
          liveVariant.id,
          selections.map((s) => ({ optionId: s.optionId, quantity: s.quantity })),
        );

        const prevQty = Math.max(1, Number(item.quantity));
        const previousUnitTotalCents = Math.round(Number(item.total_cents) / prevQty);
        const selKey = selections
          .map((s) => `${s.optionId}:${s.quantity}`)
          .sort()
          .join(',');

        items.push({
          key: `${liveProduct.id}:${liveVariant.id}:${selKey}`,
          productId: liveProduct.id,
          name: liveProduct.name,
          variantId: liveVariant.id,
          variantName: liveVariant.name,
          selections,
          quantity: prevQty,
          price: quote.totalCents,
          previousUnitTotalCents,
          priceChanged: quote.totalCents !== previousUnitTotalCents,
          valid: true,
        });
      } catch {
        unavailableItems.push({
          productName: String(item.product_name),
          variantName: String(item.variant_name),
          reason: 'Produto ou regras de complementos indisponíveis no momento.',
        });
      }
    }

    return {
      orderId: String(order.id),
      items,
      unavailableItems,
      priceChangedCount: items.filter((i) => i.priceChanged).length,
      notice:
        'Os itens foram revalidados com os preços, variações, complementos e disponibilidade atuais da loja.',
    };
  }

  async createReview(
    consumerId: string,
    tenantSlug: string,
    storeSlug: string,
    orderId: string,
    input: ConsumerReviewInput,
  ) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data: order, error } = await this.db
      .from('orders')
      .select('id, operational_status')
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('id', orderId)
      .eq('consumer_account_id', consumerId)
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Erro ao consultar pedido.');
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.operational_status !== 'delivered') {
      throw new BadRequestException('Apenas pedidos entregues podem ser avaliados.');
    }

    const { data: inserted, error: insertErr } = await this.db
      .from('consumer_order_reviews')
      .insert({
        tenant_id: tenant.id,
        store_id: store.id,
        order_id: orderId,
        consumer_account_id: consumerId,
        rating: input.rating,
        comment: input.comment ?? null,
      })
      .select('id, rating, comment, created_at')
      .single();

    if (insertErr?.code === '23505') {
      throw new ConflictException('Este pedido já possui uma avaliação registrada.');
    }
    if (insertErr || !inserted) {
      throw new InternalServerErrorException('Não foi possível registrar sua avaliação.');
    }

    return {
      id: String(inserted.id),
      rating: Number(inserted.rating),
      comment: inserted.comment ?? null,
      createdAt: String(inserted.created_at),
    };
  }

  async listAfterSales(consumerId: string, tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    const { data, error } = await this.db
      .from('consumer_after_sales_requests')
      .select('id, order_id, request_type, subject, message, status, merchant_response, resolved_at, created_at, updated_at')
      .eq('tenant_id', tenant.id)
      .eq('store_id', store.id)
      .eq('consumer_account_id', consumerId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw new InternalServerErrorException('Não foi possível listar suas solicitações.');
    return {
      items: (data ?? []).map((r: any) => ({
        id: String(r.id),
        orderId: r.order_id ?? null,
        requestType: String(r.request_type),
        subject: String(r.subject),
        message: String(r.message),
        status: String(r.status),
        merchantResponse: r.merchant_response ?? null,
        resolvedAt: r.resolved_at ?? null,
        createdAt: String(r.created_at),
      })),
    };
  }

  async createAfterSales(
    consumerId: string,
    tenantSlug: string,
    storeSlug: string,
    input: ConsumerAfterSalesCreateInput,
  ) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);
    if (input.orderId) {
      const { data: order, error: orderErr } = await this.db
        .from('orders')
        .select('id, operational_status')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('id', input.orderId)
        .eq('consumer_account_id', consumerId)
        .maybeSingle();

      if (orderErr) throw new InternalServerErrorException('Erro ao validar pedido.');
      if (!order) throw new NotFoundException('Pedido não encontrado.');
      if (input.requestType === 'cancellation_request' && order.operational_status === 'canceled') {
        throw new ConflictException('Este pedido já está cancelado.');
      }
      if (input.requestType === 'cancellation_request' && order.operational_status === 'delivered') {
        throw new BadRequestException('Pedidos já entregues devem usar o suporte pós-venda.');
      }
    }

    const { data, error } = await this.db
      .from('consumer_after_sales_requests')
      .insert({
        tenant_id: tenant.id,
        store_id: store.id,
        consumer_account_id: consumerId,
        order_id: input.orderId ?? null,
        request_type: input.requestType,
        subject: input.subject,
        message: input.message,
        status: 'open',
      })
      .select('*')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException('Já existe uma solicitação de cancelamento em aberto para este pedido.');
    }
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível registrar sua solicitação.');
    }

    return {
      id: String(data.id),
      orderId: data.order_id ?? null,
      requestType: String(data.request_type),
      subject: String(data.subject),
      message: String(data.message),
      status: String(data.status),
      createdAt: String(data.created_at),
      note: 'Solicitação registrada para análise da loja. Cancelamentos e estornos dependem de confirmação operacional/financeira.',
    };
  }

  async getBenefits(consumerId: string, tenantSlug: string, storeSlug: string) {
    const { tenant, store } = await this.publicCatalog.resolve(tenantSlug, storeSlug);

    let crmEnabled = true;
    if (this.entitlements) {
      const ent = await this.entitlements.getEntitlements(tenant.id);
      crmEnabled = ent.activeModules.includes('crm_loyalty') && ent.activeModules.includes('orders');
    }

    const policy = {
      sharedAcrossBranches: false,
      sharedAcrossTenants: false,
      note: 'Cupons, cashback e pontos são exclusivos desta unidade e não são compartilhados entre filiais ou empresas.',
    };

    if (!crmEnabled) {
      return {
        enabled: false,
        policy,
        coupons: [],
        cashback: {
          enabled: false,
          balanceCents: 0,
          expiringSoonCents: 0,
          totalEarnedCents: 0,
          totalRedeemedCents: 0,
          percentBps: 0,
          minOrderCents: 0,
          maxCashbackPerOrderCents: null,
          allowWithCoupon: false,
          history: [],
        },
        loyalty: {
          enabled: false,
          pointsBalance: 0,
          pointsExpiringSoon: 0,
          totalEarnedPoints: 0,
          totalRedeemedPoints: 0,
          pointsPerReal: 0,
          minPointsToRedeem: 0,
          rewards: [],
          history: [],
        },
      };
    }

    const now = new Date();
    const [couponsRes, cbSettingsRes, ptsSettingsRes, rewardsRes, customerRes] = await Promise.all([
      this.db
        .from('coupons')
        .select('id, code, name, description, discount_type, discount_value, max_discount_cents, min_order_cents, applies_to_fulfillment, first_order_only, max_total_uses, starts_at, expires_at')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('active', true)
        .order('created_at', { ascending: false })
        .limit(50),
      this.db
        .from('cashback_settings')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .maybeSingle(),
      this.db
        .from('loyalty_points_settings')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .maybeSingle(),
      this.db
        .from('loyalty_rewards')
        .select('id, name, description, points_cost, discount_cents')
        .eq('tenant_id', tenant.id)
        .eq('store_id', store.id)
        .eq('active', true)
        .order('points_cost', { ascending: true })
        .limit(50),
      this.db
        .from('customers')
        .select('id')
        .eq('tenant_id', tenant.id)
        .eq('consumer_account_id', consumerId)
        .maybeSingle(),
    ]);

    const visibleCoupons = (couponsRes.data ?? [])
      .filter((c: any) => {
        if (c.starts_at && new Date(c.starts_at) > now) return false;
        if (c.expires_at && new Date(c.expires_at) < now) return false;
        return true;
      })
      .map((c: any) => ({
        id: String(c.id),
        code: String(c.code),
        name: String(c.name),
        description: c.description ?? null,
        discountType: String(c.discount_type),
        discountValue: Number(c.discount_value),
        maxDiscountCents: c.max_discount_cents != null ? Number(c.max_discount_cents) : null,
        minOrderCents: Number(c.min_order_cents ?? 0),
        appliesToFulfillment: String(c.applies_to_fulfillment ?? 'both'),
        firstOrderOnly: Boolean(c.first_order_only),
        expiresAt: c.expires_at ?? null,
      }));

    let wallet = null;
    if (customerRes.data?.id && this.marketing) {
      wallet = await this.marketing.getCustomerWallet(tenant.id, store.id, String(customerRes.data.id));
    }

    const cb = cbSettingsRes.data;
    const pts = ptsSettingsRes.data;

    return {
      enabled: true,
      policy,
      coupons: visibleCoupons,
      cashback: {
        enabled: Boolean(cb?.enabled),
        balanceCents: wallet?.cashbackBalanceCents ?? 0,
        expiringSoonCents: wallet?.cashbackExpiringSoonCents ?? 0,
        totalEarnedCents: wallet?.totalEarnedCashbackCents ?? 0,
        totalRedeemedCents: wallet?.totalRedeemedCashbackCents ?? 0,
        percentBps: Number(cb?.percent_bps ?? 0),
        minOrderCents: Number(cb?.min_order_cents ?? 0),
        maxCashbackPerOrderCents: cb?.max_cashback_per_order_cents != null ? Number(cb.max_cashback_per_order_cents) : null,
        allowWithCoupon: Boolean(cb?.allow_with_coupon),
        history: wallet?.cashbackHistory ?? [],
      },
      loyalty: {
        enabled: Boolean(pts?.enabled),
        pointsBalance: wallet?.pointsBalance ?? 0,
        pointsExpiringSoon: wallet?.pointsExpiringSoon ?? 0,
        totalEarnedPoints: wallet?.totalEarnedPoints ?? 0,
        totalRedeemedPoints: wallet?.totalRedeemedPoints ?? 0,
        pointsPerReal: Number(pts?.points_per_real ?? 0),
        minPointsToRedeem: Number(pts?.min_points_to_redeem ?? 0),
        rewards: (rewardsRes.data ?? []).map((r: any) => ({
          id: String(r.id),
          name: String(r.name),
          description: r.description ?? null,
          pointsCost: Number(r.points_cost),
          discountCents: Number(r.discount_cents),
          redeemable:
            Boolean(pts?.enabled) &&
            (wallet?.pointsBalance ?? 0) >= Math.max(Number(r.points_cost), Number(pts?.min_points_to_redeem ?? 0)),
        })),
        history: wallet?.pointsHistory ?? [],
      },
    };
  }

  async deactivateAccount(
    consumerId: string,
    authUserId: string,
    accessToken: string,
    anonymize = true,
  ) {
    const { data, error } = await this.db.rpc('deactivate_or_delete_consumer_account', {
      p_consumer_account_id: consumerId,
      p_anonymize: anonymize,
    });
    if (error || !data || typeof data !== 'object') {
      throw new InternalServerErrorException('Não foi possível encerrar a conta do consumidor.');
    }

    let remoteSignOutConfirmed = false;
    try {
      const { error: signOutErr } = await this.db.auth.admin.signOut(accessToken, 'global');
      if (!signOutErr) {
        remoteSignOutConfirmed = true;
      }
    } catch {
      remoteSignOutConfirmed = false;
    }

    let authDeleted = false;
    let pendingAuthDeletion = false;
    const resolvedAuthUserId = String((data as any).authUserId || authUserId || '');

    if (anonymize && resolvedAuthUserId) {
      pendingAuthDeletion = true;
      try {
        const { error: deleteErr } = await this.db.auth.admin.deleteUser(resolvedAuthUserId);
        const isAlreadyGone =
          Boolean(deleteErr) &&
          ((deleteErr as any).status === 404 ||
            /not found|does not exist/i.test(String(deleteErr?.message || '')));
        if (!deleteErr || isAlreadyGone) {
          const { error: confirmErr } = await this.db.rpc('confirm_consumer_auth_deleted', {
            p_auth_user_id: resolvedAuthUserId,
          });
          if (!confirmErr) {
            authDeleted = true;
            pendingAuthDeletion = false;
          }
        }
      } catch {
        authDeleted = false;
        pendingAuthDeletion = true;
      }
    }

    return {
      ...(data as Record<string, unknown>),
      remoteSignOutConfirmed,
      authDeleted,
      pendingAuthDeletion,
    };
  }

  /**
   * Reprocessa a exclusão no GoTrue para contas anonimizadas que ficaram em `pending_deletion`
   * por indisponibilidade transitória de rede/provedor, mantendo bloqueio operacional até confirmação.
   */
  async retryPendingConsumerAuthDeletion(authUserId: string) {
    const { data: cls, error: clsErr } = await this.db
      .from('identity_classifications')
      .select('auth_user_id, identity_kind, status')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (clsErr || !cls) {
      throw new NotFoundException('Classificação de identidade não encontrada.');
    }
    if (cls.identity_kind !== 'consumer' || cls.status === 'active') {
      throw new ConflictException('Identidade não elegível para exclusão Auth pendente.');
    }
    if (cls.status === 'deleted') {
      return { authUserId, authDeleted: true, alreadyConfirmed: true };
    }

    const { error: deleteErr } = await this.db.auth.admin.deleteUser(authUserId);
    const isAlreadyGone =
      Boolean(deleteErr) &&
      ((deleteErr as any).status === 404 ||
        /not found|does not exist/i.test(String(deleteErr?.message || '')));

    if (deleteErr && !isAlreadyGone) {
      throw new InternalServerErrorException('Falha ao excluir usuário Auth pendente; classificação permanece bloqueada.');
    }

    const { error: confirmErr } = await this.db.rpc('confirm_consumer_auth_deleted', {
      p_auth_user_id: authUserId,
    });
    if (confirmErr) {
      throw new InternalServerErrorException('Usuário Auth removido, mas falhou ao confirmar status final.');
    }

    return { authUserId, authDeleted: true, alreadyConfirmed: false };
  }

  async validateCoupon(
    consumerId: string,
    tenantSlug: string,
    storeSlug: string,
    input: { code: string; fulfillmentType: 'delivery' | 'pickup'; customerPhone?: string; customerId?: string | null; items: any[] },
  ) {
    return this.ordersService.validatePublicCoupon(tenantSlug, storeSlug, input, {
      consumerAccountId: consumerId,
    });
  }

  async createAuthenticatedOrder(
    consumerId: string,
    tenantSlug: string,
    storeSlug: string,
    input: AuthenticatedCheckoutInput,
    requestId?: string,
  ) {
    return this.ordersService.createPublicOrder(
      tenantSlug,
      storeSlug,
      input,
      { consumerAccountId: consumerId },
      requestId,
    );
  }
}
