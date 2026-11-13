import { createHash } from 'node:crypto';
import type { CouponValidationResult } from '@saas/contracts';

export interface CouponPolicyRow {
  id: string;
  code: string;
  name: string;
  discount_type: 'percentage' | 'fixed';
  discount_value: number;
  max_discount_cents: number | null;
  min_order_cents: number;
  applies_to_fulfillment: 'delivery' | 'pickup' | 'both';
  first_order_only: boolean;
  max_total_uses: number | null;
  max_uses_per_customer: number | null;
  eligible_product_ids: string[] | null;
  eligible_category_ids: string[] | null;
  starts_at: string | null;
  expires_at: string | null;
  active: boolean;
}

export interface CouponEvaluationContext {
  coupon: CouponPolicyRow | null;
  code: string;
  fulfillmentType: 'delivery' | 'pickup';
  items: Array<{
    productId: string;
    categoryId?: string | null;
    lineTotalCents: number;
  }>;
  totalUsesCount: number;
  customerUsesCount: number;
  customerPriorValidOrdersCount: number;
  hasIdentifiableCustomer: boolean;
  now?: Date;
}

export function hashCustomerPhone(phone: string | null | undefined): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  return createHash('sha256').update(digits).digest('hex');
}

export function evaluateCouponPolicy(ctx: CouponEvaluationContext): CouponValidationResult {
  const normalizedCode = ctx.code.trim().toUpperCase();
  const now = ctx.now ?? new Date();
  const subtotalCents = ctx.items.reduce((sum, item) => sum + Math.max(0, item.lineTotalCents), 0);

  const fail = (reason: string, eligibleSubtotalCents = 0): CouponValidationResult => ({
    valid: false,
    couponId: ctx.coupon?.id ?? null,
    code: normalizedCode,
    name: ctx.coupon?.name ?? null,
    discountType: ctx.coupon?.discount_type ?? null,
    eligibleSubtotalCents,
    discountCents: 0,
    reason,
  });

  if (!ctx.coupon) {
    return fail('Cupom não encontrado para esta loja.');
  }

  const c = ctx.coupon;
  if (!c.active) {
    return fail('Este cupom está inativo.');
  }
  if (c.starts_at && now < new Date(c.starts_at)) {
    return fail('Este cupom ainda não está vigente.');
  }
  if (c.expires_at && now > new Date(c.expires_at)) {
    return fail('Este cupom está expirado.');
  }
  if (c.applies_to_fulfillment !== 'both' && c.applies_to_fulfillment !== ctx.fulfillmentType) {
    return fail(
      c.applies_to_fulfillment === 'delivery'
        ? 'Este cupom é válido apenas para entregas (delivery).'
        : 'Este cupom é válido apenas para retirada no local.',
    );
  }
  if (subtotalCents < c.min_order_cents) {
    return fail(
      `Valor mínimo de pedido não atingido (mínimo R$ ${(c.min_order_cents / 100).toFixed(2).replace('.', ',')}).`,
    );
  }
  if (c.max_total_uses !== null && ctx.totalUsesCount >= c.max_total_uses) {
    return fail('Este cupom atingiu o limite máximo de utilizações.');
  }
  if (c.first_order_only) {
    if (!ctx.hasIdentifiableCustomer) {
      return fail('Cupom de primeira compra exige identificação do cliente.');
    }
    if (ctx.customerPriorValidOrdersCount > 0) {
      return fail('Este cupom é exclusivo para a primeira compra.');
    }
  }
  if (c.max_uses_per_customer !== null) {
    if (!ctx.hasIdentifiableCustomer) {
      return fail('Cupom com limite por cliente exige identificação do cliente.');
    }
    if (ctx.customerUsesCount >= c.max_uses_per_customer) {
      return fail('Você já atingiu o limite de usos para este cupom.');
    }
  }

  const allowedProducts = new Set(c.eligible_product_ids ?? []);
  const allowedCategories = new Set(c.eligible_category_ids ?? []);
  const hasProductScope = allowedProducts.size > 0 || allowedCategories.size > 0;

  const eligibleSubtotalCents = hasProductScope
    ? ctx.items.reduce((sum, item) => {
        const matchProduct = allowedProducts.has(item.productId);
        const matchCategory = item.categoryId ? allowedCategories.has(item.categoryId) : false;
        return matchProduct || matchCategory ? sum + Math.max(0, item.lineTotalCents) : sum;
      }, 0)
    : subtotalCents;

  if (eligibleSubtotalCents <= 0) {
    return fail('Nenhum item do carrinho é elegível para este cupom.', 0);
  }

  let discountCents = 0;
  if (c.discount_type === 'percentage') {
    discountCents = Math.floor((eligibleSubtotalCents * c.discount_value) / 100);
    if (c.max_discount_cents !== null && c.max_discount_cents > 0) {
      discountCents = Math.min(discountCents, c.max_discount_cents);
    }
  } else {
    discountCents = c.discount_value;
  }

  discountCents = Math.max(0, Math.min(eligibleSubtotalCents, discountCents));

  if (discountCents <= 0) {
    return fail('O cupom não gera desconto para os itens informados.', eligibleSubtotalCents);
  }

  return {
    valid: true,
    couponId: c.id,
    code: c.code,
    name: c.name,
    discountType: c.discount_type,
    eligibleSubtotalCents,
    discountCents,
    reason: null,
  };
}

