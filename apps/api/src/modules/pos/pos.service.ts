import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  PosCatalogCategory,
  PosCatalogModifierGroup,
  PosCatalogProduct,
  PosCatalogResponse,
  PosCreateOrderInput,
  PosCreateOrderResponse,
  PosCustomerSearchQuery,
  PosCustomersSearchResponse,
  PosItemInput,
  PosQuoteInput,
  PosQuoteResponse,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import {
  loadProductOptionOverrides,
  resolveEffectiveGroupForProduct,
  type ProductGroupLinkRow,
} from '../catalog/modifier-rules-resolver.js';
import { CashService } from '../cash/cash.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PrintingService } from '../printing/printing.service.js';
import { PizzasService } from '../catalog/pizzas.service.js';

function fingerprint(value: unknown): string {
  const normalize = (input: any): any =>
    Array.isArray(input)
      ? input.map(normalize)
      : input && typeof input === 'object'
        ? Object.keys(input)
            .sort()
            .reduce((out: Record<string, unknown>, key) => {
              out[key] = normalize(input[key]);
              return out;
            }, {})
        : input;
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}

@Injectable()
export class PosService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
    private readonly cash: CashService,
    private readonly orders: OrdersService,
    @Optional() @Inject(EntitlementsService) private readonly entitlements?: EntitlementsService,
    @Optional() @Inject(MarketingService) private readonly marketing?: MarketingService,
    @Optional() @Inject(NotificationsService) private readonly notifications?: NotificationsService,
    @Optional() @Inject(PrintingService) private readonly printing?: PrintingService,
    @Optional() @Inject(PizzasService) private readonly pizzas?: PizzasService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async getCatalog(tenantId: string, storeId: string): Promise<PosCatalogResponse> {
    const pizzas = await this.pizzas?.publicMenu(tenantId,storeId) ?? [];
    const [categoriesRes, settingsRes, cashState] = await Promise.all([
      this.db
        .from('catalog_categories')
        .select('id,name,position')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .order('position')
        .order('id')
        .limit(200),
      this.db
        .from('store_order_settings')
        .select('pickup_enabled,cash_enabled,card_enabled,pix_enabled')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
      this.cash.getCurrentSession(tenantId, storeId),
    ]);

    if (categoriesRes.error || settingsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os dados do PDV');
    }

    const categories: PosCatalogCategory[] = (categoriesRes.data ?? []).map((c: any) => ({
      id: String(c.id),
      name: String(c.name),
      position: Number(c.position ?? 0),
    }));

    const categoryIds = categories.map((c) => c.id);
    if (!categoryIds.length) {
      return {
        categories: [],
        products: [],
        pizzas,
        storeOrderSettings: {
          pickupEnabled: settingsRes.data?.pickup_enabled ?? true,
          cashEnabled: settingsRes.data?.cash_enabled ?? true,
          cardEnabled: settingsRes.data?.card_enabled ?? true,
          pixEnabled: settingsRes.data?.pix_enabled ?? true,
        },
        openCashSession: cashState.session
          ? {
              id: cashState.session.id,
              openedAt: cashState.session.openedAt,
              openingBalanceCents: cashState.session.openingBalanceCents,
            }
          : null,
        capabilities: {
          fractionalPizzaEnabled: pizzas.length > 0,
          fractionalPizzaLimitationNote:
            pizzas.length ? '' : 'Nenhuma pizza publicada e disponível nesta unidade.',
        },
      };
    }

    const productsRes = await this.db
      .from('catalog_products')
      .select('id,category_id,name,description,image_path,position')
      .eq('tenant_id', tenantId)
      .eq('status', 'active')
      .in('category_id', categoryIds)
      .order('position')
      .order('id')
      .limit(500);

    if (productsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar os produtos do PDV');
    }

    const productRows = productsRes.data ?? [];
    const productIds = productRows.map((p: any) => String(p.id));

    if (!productIds.length) {
      return {
        categories,
        products: [],
        pizzas,
        storeOrderSettings: {
          pickupEnabled: settingsRes.data?.pickup_enabled ?? true,
          cashEnabled: settingsRes.data?.cash_enabled ?? true,
          cardEnabled: settingsRes.data?.card_enabled ?? true,
          pixEnabled: settingsRes.data?.pix_enabled ?? true,
        },
        openCashSession: cashState.session
          ? {
              id: cashState.session.id,
              openedAt: cashState.session.openedAt,
              openingBalanceCents: cashState.session.openingBalanceCents,
            }
          : null,
        capabilities: {
          fractionalPizzaEnabled: pizzas.length > 0,
          fractionalPizzaLimitationNote:
            pizzas.length ? '' : 'Nenhuma pizza publicada e disponível nesta unidade.',
        },
      };
    }

    const [variantsRes, storeVariantsRes, productGroupsRes] = await Promise.all([
      this.db
        .from('catalog_variants')
        .select('id,product_id,name,sku,price_cents,position')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .in('product_id', productIds)
        .order('position')
        .order('id'),
      this.db
        .from('catalog_store_variants')
        .select('product_id,variant_id,available,price_override_cents')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('product_id', productIds),
      this.db
        .from('catalog_product_groups')
        .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active,display_name,display_description')
        .eq('tenant_id', tenantId)
        .in('product_id', productIds)
        .order('position'),
    ]);

    if (variantsRes.error || storeVariantsRes.error || productGroupsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar variações e complementos');
    }

    const groupIds = Array.from(
      new Set((productGroupsRes.data ?? []).map((pg: any) => String(pg.group_id))),
    );

    const [groupsRes, optionsRes, overridesMap] = groupIds.length
      ? await Promise.all([
          this.db
            .from('catalog_modifier_groups')
            .select('id,name,description,min_quantity,max_quantity,free_quantity,max_per_option,active,position')
            .eq('tenant_id', tenantId)
            .eq('active', true)
            .in('id', groupIds)
            .order('position'),
          this.db
            .from('catalog_modifier_options')
            .select('id,group_id,name,description,price_cents,max_quantity,active,position')
            .eq('tenant_id', tenantId)
            .eq('active', true)
            .in('group_id', groupIds)
            .order('position'),
          loadProductOptionOverrides(this.db, tenantId, productIds),
        ])
      : [{ data: [], error: null }, { data: [], error: null }, new Map()];

    if (groupsRes.error || optionsRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar opções de complementos');
    }

    const storeVariantMap = new Map<string, any>();
    for (const sv of storeVariantsRes.data ?? []) {
      storeVariantMap.set(`${sv.product_id}:${sv.variant_id}`, sv);
    }

    const rawOptionsByGroup = new Map<string, any[]>();
    for (const opt of optionsRes.data ?? []) {
      const list = rawOptionsByGroup.get(opt.group_id) ?? [];
      list.push(opt);
      rawOptionsByGroup.set(opt.group_id, list);
    }

    const rawGroupsMap = new Map<string, any>();
    for (const g of groupsRes.data ?? []) {
      rawGroupsMap.set(String(g.id), g);
    }

    const groupsByProduct = new Map<string, PosCatalogModifierGroup[]>();
    for (const pg of (productGroupsRes.data ?? []) as ProductGroupLinkRow[]) {
      if (pg.active === false) continue;
      const rawGrp = rawGroupsMap.get(String(pg.group_id));
      if (!rawGrp) continue;
      const eff = resolveEffectiveGroupForProduct(
        rawGrp,
        pg,
        rawOptionsByGroup.get(String(pg.group_id)) ?? [],
        overridesMap.get(`${pg.product_id}::${pg.group_id}`) ?? new Map(),
      );
      if (!eff.active) continue;
      const list = groupsByProduct.get(pg.product_id) ?? [];
      list.push({
        id: eff.id,
        name: eff.name,
        description: eff.description,
        minQuantity: eff.min_quantity,
        maxQuantity: eff.max_quantity,
        freeQuantity: eff.free_quantity,
        maxPerOption: eff.max_per_option,
        options: eff.options
          .filter((o) => o.active)
          .map((o) => ({
            id: o.id,
            name: o.name,
            description: o.description,
            priceCents: o.price_cents,
            maxQuantity: o.max_quantity,
          })),
      });
      groupsByProduct.set(pg.product_id, list);
    }

    const variantsByProduct = new Map<string, any[]>();
    for (const v of variantsRes.data ?? []) {
      const sv = storeVariantMap.get(`${v.product_id}:${v.id}`);
      const available = Boolean(sv?.available);
      const priceCents = Number(sv?.price_override_cents ?? v.price_cents);
      const list = variantsByProduct.get(v.product_id) ?? [];
      list.push({
        id: String(v.id),
        name: String(v.name),
        sku: v.sku ?? null,
        priceCents,
        available,
      });
      variantsByProduct.set(v.product_id, list);
    }

    const products: PosCatalogProduct[] = await Promise.all(
      productRows.map(async (p: any) => {
        const variants = variantsByProduct.get(p.id) ?? [];
        const availableVariants = variants.filter((v) => v.available);
        let imageUrl: string | null = null;
        if (p.image_path && String(p.image_path).startsWith(`${tenantId}/${p.id}/`)) {
          const signed = await this.db.storage
            .from('catalog-images')
            .createSignedUrl(p.image_path, 600);
          if (!signed.error) {
            imageUrl = signed.data?.signedUrl ?? null;
          }
        }
        return {
          id: String(p.id),
          categoryId: String(p.category_id),
          name: String(p.name),
          description: p.description ?? null,
          imageUrl,
          available: availableVariants.length > 0,
          minPriceCents: availableVariants.length
            ? Math.min(...availableVariants.map((v) => v.priceCents))
            : null,
          variants,
          modifierGroups: groupsByProduct.get(p.id) ?? [],
        };
      }),
    );

    return {
      categories,
      products,
      pizzas,
      storeOrderSettings: {
        pickupEnabled: settingsRes.data?.pickup_enabled ?? true,
        cashEnabled: settingsRes.data?.cash_enabled ?? true,
        cardEnabled: settingsRes.data?.card_enabled ?? true,
        pixEnabled: settingsRes.data?.pix_enabled ?? true,
      },
      openCashSession: cashState.session
        ? {
            id: cashState.session.id,
            openedAt: cashState.session.openedAt,
            openingBalanceCents: cashState.session.openingBalanceCents,
          }
        : null,
      capabilities: {
        fractionalPizzaEnabled: pizzas.length > 0,
        fractionalPizzaLimitationNote:
          pizzas.length ? '' : 'Nenhuma pizza publicada e disponível nesta unidade.',
      },
    };
  }

  async searchCustomers(
    tenantId: string,
    query: PosCustomerSearchQuery,
  ): Promise<PosCustomersSearchResponse> {
    const rawTerm = query.q?.trim() ?? '';
    const escapedTerm = rawTerm.replace(/[\\%_]/g, '');
    const digitsOnly = rawTerm.replace(/\D/g, '');

    let dbQuery = this.db
      .from('customers')
      .select('id,name,phone,created_at')
      .eq('tenant_id', tenantId);

    if (escapedTerm.length > 0) {
      if (digitsOnly.length >= 2 && digitsOnly.length === rawTerm.replace(/[\s+()-]/g, '').length) {
        dbQuery = dbQuery.ilike('phone', `%${digitsOnly}%`);
      } else if (digitsOnly.length >= 2) {
        dbQuery = dbQuery.or(`name.ilike.%${escapedTerm}%,phone.ilike.%${digitsOnly}%`);
      } else {
        dbQuery = dbQuery.ilike('name', `%${escapedTerm}%`);
      }
    }

    const { data, error } = await dbQuery
      .order('updated_at', { ascending: false })
      .limit(query.limit);

    if (error) {
      throw new BadRequestException('Erro ao pesquisar clientes: ' + error.message);
    }

    return {
      items: (data ?? []).map((row: any) => ({
        id: String(row.id),
        name: String(row.name),
        phone: String(row.phone),
        createdAt: String(row.created_at),
      })),
    };
  }

  private async buildPricedSnapshots(
    tenantId: string,
    storeId: string,
    items: PosItemInput[],
  ) {
    const snapshots: Array<{
      productId: string;
      productName: string;
      variantId: string;
      variantName: string;
      quantity: number;
      unitPriceCents: number;
      extrasCents: number;
      totalCents: number;
      notes?: string;
      itemKind?: 'pizza';
      pizza?: import('@saas/contracts').PizzaSelection;
      modifiers: Array<{
        groupId: string;
        groupName: string;
        optionId: string;
        optionName: string;
        quantity: number;
        unitPriceCents: number;
        totalCents: number;
      }>;
    }> = [];

    for (const item of items) {
      if ('pizza' in item) {
        if (!this.pizzas) throw new BadRequestException('Configurador de pizzas indisponível.');
        const resolved = await this.pizzas.quote(tenantId,storeId,item.productId,item.pizza);
        if (item.variantId !== resolved.variantId) throw new BadRequestException('Tamanho de pizza inválido.');
        snapshots.push({itemKind:'pizza',pizza:item.pizza,productId:item.productId,productName:resolved.pizzaName,
          variantId:resolved.variantId,variantName:resolved.sizeName,quantity:item.quantity,notes:item.notes,
          unitPriceCents:resolved.baseCents,extrasCents:resolved.extrasCents,totalCents:resolved.unitTotalCents*item.quantity,modifiers:[]});
        continue;
      }
      const product = await this.catalog.get('catalog_products', tenantId, item.productId);
      if (product.product_kind === 'combo') {
        throw new BadRequestException(
          `O item "${product.name}" é um combo e ainda não é suportado no PDV.`,
        );
      }
      const variants = await this.catalog.variantsForStore(
        tenantId,
        storeId,
        item.productId,
        100,
        0,
      );
      const variant = variants.items.find(
        (row: any) => row.id === item.variantId && row.active && row.availability?.available,
      );
      if (!variant) {
        throw new BadRequestException(
          `Produto ou variação indisponível nesta loja (${product.name})`,
        );
      }

      const quote = await this.catalog.price(
        tenantId,
        storeId,
        item.productId,
        item.variantId,
        item.selections,
      );

      const links = await this.db
        .from('catalog_product_groups')
        .select('group_id')
        .eq('tenant_id', tenantId)
        .eq('product_id', item.productId);

      if (links.error) {
        throw new InternalServerErrorException('Não foi possível validar complementos');
      }

      const groupIds = (links.data ?? []).map((row: any) => row.group_id);
      const [groups, options, optionOverrides] = groupIds.length
        ? await Promise.all([
            this.db
              .from('catalog_modifier_groups')
              .select('id,name')
              .eq('tenant_id', tenantId)
              .in('id', groupIds),
            this.db
              .from('catalog_modifier_options')
              .select('id,group_id,name,price_cents')
              .eq('tenant_id', tenantId)
              .in('group_id', groupIds),
            loadProductOptionOverrides(this.db, tenantId, [item.productId]),
          ])
        : [{ data: [], error: null }, { data: [], error: null }, new Map()];

      if (groups.error || options.error) {
        throw new InternalServerErrorException('Não foi possível validar complementos');
      }

      const groupNames = new Map((groups.data ?? []).map((g: any) => [g.id, g.name]));
      const optionRows = new Map((options.data ?? []).map((o: any) => [o.id, o]));

      snapshots.push({
        productId: product.id,
        productName: product.name,
        variantId: variant.id,
        variantName: variant.name,
        quantity: item.quantity,
        unitPriceCents: quote.baseCents,
        extrasCents: quote.extrasCents,
        totalCents: quote.totalCents * item.quantity,
        notes: item.notes?.trim() || undefined,
        modifiers: item.selections.map((selection) => {
          const option = optionRows.get(selection.optionId);
          if (!option) {
            throw new BadRequestException('Complemento inválido');
          }
          const ov = optionOverrides.get(`${item.productId}::${option.group_id}`)?.get(option.id);
          const effPriceCents = typeof ov?.price_cents === 'number' ? ov.price_cents : option.price_cents;
          return {
            groupId: option.group_id,
            groupName: groupNames.get(option.group_id) ?? '',
            optionId: option.id,
            optionName: option.name,
            quantity: selection.quantity,
            unitPriceCents: effPriceCents,
            totalCents: effPriceCents * selection.quantity,
          };
        }),
      });
    }

    const subtotalCents = snapshots.reduce((sum, item) => sum + item.totalCents, 0);
    if(!Number.isSafeInteger(subtotalCents)||subtotalCents>100_000_000)throw new BadRequestException('O total do pedido excede o limite permitido.');
    return {
      snapshots,
      subtotalCents,
      totalCents: subtotalCents,
    };
  }

  private async isCrmLoyaltyEnabled(tenantId: string): Promise<boolean> {
    if (!this.marketing) return false;
    if (!this.entitlements) return true;
    const ent = await this.entitlements.getEntitlements(tenantId);
    return ent.activeModules.includes('crm_loyalty') && ent.activeModules.includes('orders');
  }

  async getCustomerLoyaltyForPos(tenantId: string, storeId: string, customerId: string) {
    if (!(await this.isCrmLoyaltyEnabled(tenantId)) || !this.marketing) {
      return { enabled: false, cashbackBalanceCents: 0, pointsBalance: 0 };
    }
    const wallet = await this.marketing.getCustomerWallet(tenantId, storeId, customerId);
    return {
      enabled: true,
      customerId: wallet.customerId,
      cashbackBalanceCents: wallet.cashbackBalanceCents,
      pointsBalance: wallet.pointsBalance,
    };
  }

  async getRewardsForPos(tenantId: string, storeId: string) {
    if (!(await this.isCrmLoyaltyEnabled(tenantId)) || !this.marketing) {
      return [];
    }
    const rewards = await this.marketing.listRewards(tenantId, storeId);
    return rewards.filter((r: any) => r.active);
  }

  private async resolvePosPromotion(
    tenantId: string,
    storeId: string,
    subtotalCents: number,
    snapshots: Array<{ productId: string; totalCents: number }>,
    opts: {
      couponCode?: string;
      customerId?: string | null;
      customerPhone?: string;
      cashbackRedeemedCents?: number;
      pointsRewardId?: string | null;
    },
  ): Promise<{
    discountCents: number;
    couponId?: string;
    couponCode?: string;
    cashbackRedeemedCents?: number;
    pointsRewardId?: string;
    pointsRedeemed?: number;
  }> {
    const hasPromo =
      Boolean(opts.couponCode) ||
      (opts.cashbackRedeemedCents ?? 0) > 0 ||
      Boolean(opts.pointsRewardId);
    if (!hasPromo) {
      return { discountCents: 0 };
    }

    if (!(await this.isCrmLoyaltyEnabled(tenantId)) || !this.marketing) {
      throw new BadRequestException('O módulo de Marketing e Fidelidade não está habilitado para esta loja.');
    }

    if (opts.couponCode) {
      const check = await this.marketing.validateCouponForStore(tenantId, storeId, {
        code: opts.couponCode,
        fulfillmentType: 'pickup',
        customerId: opts.customerId ?? null,
        customerPhone: opts.customerPhone,
        items: snapshots.map((s) => ({ productId: s.productId, lineTotalCents: s.totalCents })),
      });
      if (!check.valid || !check.couponId) {
        throw new BadRequestException(check.reason || 'Cupom inválido ou não aplicável.');
      }
      return {
        discountCents: check.discountCents,
        couponId: check.couponId,
        couponCode: check.code,
      };
    }

    if ((opts.cashbackRedeemedCents ?? 0) > 0) {
      if (!opts.customerId) {
        throw new BadRequestException('Identifique o cliente cadastrado para resgatar cashback no PDV.');
      }
      const wallet = await this.marketing.getCustomerWallet(tenantId, storeId, opts.customerId);
      const requested = opts.cashbackRedeemedCents!;
      if (wallet.cashbackBalanceCents < requested) {
        throw new BadRequestException('Saldo de cashback insuficiente para este cliente.');
      }
      const discountCents = Math.min(subtotalCents, requested);
      return {
        discountCents,
        cashbackRedeemedCents: discountCents,
      };
    }

    if (opts.pointsRewardId) {
      if (!opts.customerId) {
        throw new BadRequestException('Identifique o cliente cadastrado para resgatar pontos no PDV.');
      }
      const [wallet, rewards] = await Promise.all([
        this.marketing.getCustomerWallet(tenantId, storeId, opts.customerId),
        this.marketing.listRewards(tenantId, storeId),
      ]);
      const reward = rewards.find((r: any) => r.id === opts.pointsRewardId && r.active);
      if (!reward) {
        throw new BadRequestException('Recompensa não encontrada ou inativa.');
      }
      if (wallet.pointsBalance < reward.pointsCost) {
        throw new BadRequestException('Saldo de pontos insuficiente para resgatar esta recompensa.');
      }
      return {
        discountCents: Math.min(subtotalCents, reward.discountCents),
        pointsRewardId: reward.id,
        pointsRedeemed: reward.pointsCost,
      };
    }

    return { discountCents: 0 };
  }

  async quoteOrder(
    tenantId: string,
    storeId: string,
    input: PosQuoteInput,
  ): Promise<PosQuoteResponse> {
    const { snapshots, subtotalCents } = await this.buildPricedSnapshots(
      tenantId,
      storeId,
      input.items,
    );

    const promo = await this.resolvePosPromotion(tenantId, storeId, subtotalCents, snapshots, {
      couponCode: input.couponCode,
      customerId: input.customerId,
      cashbackRedeemedCents: input.cashbackRedeemedCents,
      pointsRewardId: input.pointsRewardId,
    });
    const totalCents = Math.max(0, subtotalCents - promo.discountCents);

    return {
      currency: 'BRL',
      subtotalCents,
      discountCents: promo.discountCents,
      totalCents,
      couponCode: promo.couponCode ?? null,
      cashbackRedeemedCents: promo.cashbackRedeemedCents ?? 0,
      pointsRewardId: promo.pointsRewardId ?? null,
      pointsRedeemed: promo.pointsRedeemed ?? 0,
      items: snapshots.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        variantId: item.variantId,
        variantName: item.variantName,
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
        extrasCents: item.extrasCents,
        lineTotalCents: item.totalCents,
      })),
    };
  }

  async createOrder(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: PosCreateOrderInput,
  ): Promise<PosCreateOrderResponse> {
    const { snapshots, subtotalCents } = await this.buildPricedSnapshots(
      tenantId,
      storeId,
      input.items,
    );

    const promo = await this.resolvePosPromotion(tenantId, storeId, subtotalCents, snapshots, {
      couponCode: input.couponCode,
      customerId: input.customerId,
      customerPhone: input.customerPhone,
      cashbackRedeemedCents: input.cashbackRedeemedCents,
      pointsRewardId: input.pointsRewardId,
    });
    const totalCents = Math.max(0, subtotalCents - promo.discountCents);

    if (input.expectedTotalCents !== undefined && input.expectedTotalCents !== totalCents) {
      throw new ConflictException(
        'Os preços ou descontos do pedido mudaram. Revise o carrinho do PDV e confirme o novo total.',
      );
    }

    if (
      input.paymentMethod === 'cash' &&
      input.changeForCents != null &&
      input.changeForCents < totalCents
    ) {
      throw new BadRequestException(
        'O valor informado para troco não pode ser menor que o total do pedido.',
      );
    }

    const payload = {
      customerId: input.customerId || null,
      customerName: input.customerName?.trim() || null,
      customerPhone: input.customerPhone?.replace(/\D/g, '') || null,
      paymentMethod: input.paymentMethod,
      confirmPayment: Boolean(input.confirmPayment),
      changeForCents:
        input.paymentMethod === 'cash' && input.changeForCents != null
          ? input.changeForCents
          : null,
      proofReference: input.proofReference?.trim() || null,
      notes: input.notes?.trim() || null,
      couponId: promo.couponId ?? null,
      discountCents: promo.discountCents,
      cashbackRedeemedCents: promo.cashbackRedeemedCents ?? 0,
      pointsRewardId: promo.pointsRewardId ?? null,
      items: snapshots,
    };

    const requestHash = fingerprint({
      customerId: payload.customerId,
      customerName: payload.customerName,
      customerPhone: payload.customerPhone,
      paymentMethod: payload.paymentMethod,
      confirmPayment: payload.confirmPayment,
      changeForCents: payload.changeForCents,
      proofReference: payload.proofReference,
      notes: payload.notes,
      couponCode: input.couponCode ?? null,
      cashbackRedeemedCents: input.cashbackRedeemedCents ?? 0,
      pointsRewardId: input.pointsRewardId ?? null,
      items: input.items,
    });

    const { data, error } = await this.db.rpc('create_pos_order', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_id: actorId,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: requestHash,
      p_payload: payload,
    });

    if (error?.message?.includes('idempotency_key_reused')) {
      throw new ConflictException(
        'Esta chave de idempotência já foi utilizada em outra venda com dados diferentes.',
      );
    }
    if (error?.message?.includes('cash_session_required')) {
      throw new BadRequestException(
        'É obrigatório ter uma sessão de caixa aberta para confirmar vendas em dinheiro no PDV.',
      );
    }
    if (error?.message?.includes('invalid_change_amount')) {
      throw new BadRequestException(
        'O valor informado para troco é menor que o total do pedido.',
      );
    }
    if (error?.message?.includes('payment_method_not_available')) {
      throw new BadRequestException(
        'A forma de pagamento selecionada não está habilitada nesta loja.',
      );
    }
    if (error?.message?.includes('customer_not_found')) {
      throw new NotFoundException('Cliente não encontrado para esta empresa.');
    }
    if (error?.message?.includes('insufficient_cashback_balance')) {
      throw new ConflictException('Saldo de cashback insuficiente para concluir o resgate.');
    }
    if (error?.message?.includes('insufficient_points_balance')) {
      throw new ConflictException('Saldo de pontos insuficiente para resgatar a recompensa.');
    }
    if (error?.message?.includes('coupon_')) {
      throw new ConflictException('O cupom informado não está mais disponível ou atingiu o limite.');
    }
    if (error?.message?.includes('combo_requires_composition')) {
      throw new BadRequestException('Combos ainda não são suportados no PDV.');
    }
    if (error?.message?.includes('insufficient_inventory')) {
      const detail = error.message.split('insufficient_inventory:')[1]?.trim();
      throw new ConflictException(
        detail
          ? `Estoque insuficiente para o ingrediente "${detail}".`
          : 'Estoque insuficiente para registrar o pedido no PDV.',
      );
    }
    if (error) {
      throw new BadRequestException(
        'Não foi possível registrar o pedido no PDV: ' + error.message,
      );
    }

    const result = data as PosCreateOrderResponse;
    if (
      Boolean(input.confirmPayment) &&
      result?.id &&
      (await this.isCrmLoyaltyEnabled(tenantId)) &&
      this.marketing
    ) {
      await this.marketing.accrueOrderLoyalty(tenantId, storeId, result.id, actorId).catch(() => null);
    }

    if (this.notifications && result?.id && !result.replayed) {
      await this.notifications.syncOrderCreatedSafe({
        tenantId,
        storeId,
        orderId: result.id,
        orderNumber: Number(result.orderNumber ?? 0),
        origin: 'pos',
        fulfillmentType: result.fulfillmentType ?? 'pickup',
        operationalStatus: result.operationalStatus ?? 'accepted',
      });
    }

    if (this.printing && result?.id && !result.replayed) {
      await this.printing.enqueueAutoPrintForOrderSafe({
        tenantId,
        storeId,
        orderId: result.id,
        trigger: 'auto_pos_order',
        actorUserId: actorId,
      });
    }

    return result;
  }

  async getOrderDetail(tenantId: string, storeId: string, orderId: string) {
    return this.orders.adminDetail(tenantId, storeId, orderId);
  }
}

