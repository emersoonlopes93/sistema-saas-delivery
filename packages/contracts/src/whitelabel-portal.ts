import { whatsappConsentSchema } from './transactional-whatsapp.js';
import type { StorefrontPresentation } from './store.js';
import { z } from 'zod';
import { BRAZILIAN_UFS, normalizeBrazilianPhone, normalizeCEP } from './br-validators.js';
import { checkoutConversionContextSchema } from './conversion.js';
import { checkoutItemInputSchema } from './orders.js';

export const BRANDING_ASSET_SLOTS = ['logo', 'cover', 'app_icon', 'share_image'] as const;
export type BrandingAssetSlot = (typeof BRANDING_ASSET_SLOTS)[number];
export const brandingAssetSlotSchema = z.enum(BRANDING_ASSET_SLOTS);

export const DEFAULT_STORE_BRANDING_COLORS = {
  primaryColor: '#c84b31',
  accentColor: '#1f513f',
  backgroundColor: '#f7f4ef',
  surfaceColor: '#ffffff',
  textColor: '#171411',
} as const;

export const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use uma cor hexadecimal válida no formato #RRGGBB')
  .transform((v) => v.toLowerCase());

const optionalHexColorPatch = hexColorSchema
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null));

const optionalBrandingText = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} deve ter no máximo ${max} caracteres`)
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value))
    .superRefine((value, ctx) => {
      if (value !== null && value !== undefined && value.length < min) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} deve ter pelo menos ${min} caracteres`,
        });
      }
    });

export const storeBrandingUpdateSchema = z
  .object({
    displayName: optionalBrandingText(2, 80, 'Nome comercial'),
    description: optionalBrandingText(0, 400, 'Descrição comercial'),
    primaryColor: optionalHexColorPatch,
    accentColor: optionalHexColorPatch,
    backgroundColor: optionalHexColorPatch,
    surfaceColor: optionalHexColorPatch,
    textColor: optionalHexColorPatch,
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export type StoreBrandingUpdateInput = z.infer<typeof storeBrandingUpdateSchema>;

export interface StoreBrandingPublic {
  displayName: string;
  description: string | null;
  primaryColor: string;
  accentColor: string;
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  logoUrl: string | null;
  coverUrl: string | null;
  appIconUrl: string | null;
  appIconMime: 'image/png' | 'image/jpeg' | 'image/webp' | null;
  pwaIconUrls?: {
    '192': string | null;
    '512': string | null;
    maskable: string | null;
    apple: string | null;
  };
  shareImageUrl: string | null;
  hasCustomBranding: boolean;
  updatedAt: string | null;
}

export interface StorePublicIdentityResponse {
  store: {
    id: string;
    name: string;
    slug: string;
    publicSlug?: string | null;
    canonicalPath?: string;
    businessName: string;
    tenantSlug: string;
    phone: string | null;
    addressSummary: string | null;
  };
  branding: StoreBrandingPublic;
  presentation?: StorefrontPresentation;
}

const consumerPhoneOptionalSchema = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return normalizeBrazilianPhone(value);
  })
  .superRefine((value, ctx) => {
    if (value === null || value === undefined) return;
    if (!/^[0-9]{10,13}$/.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe um telefone brasileiro válido com DDD',
      });
    }
  });

export const consumerRegisterSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Nome completo obrigatório').max(160),
    email: z.string().trim().toLowerCase().email('E-mail inválido').max(254),
    password: z
      .string()
      .min(8, 'A senha deve ter pelo menos 8 caracteres')
      .max(128, 'Senha muito longa'),
    phone: consumerPhoneOptionalSchema,
    acceptPrivacy: z.literal(true, {
      errorMap: () => ({ message: 'É necessário aceitar a política de privacidade' }),
    }),
    marketingOptIn: z.boolean().optional().default(false),
    whatsappOptIn: z.boolean().optional().default(false),
    pushOptIn: z.boolean().optional().default(false),
    redirectTo: z.string().trim().max(500).optional(),
    jarId: z.string().uuid().optional(),
  })
  .strict();
export type ConsumerRegisterInput = z.infer<typeof consumerRegisterSchema>;

export const consumerLoginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email('E-mail inválido').max(254),
    password: z.string().min(1, 'Senha obrigatória').max(128),
    jarId: z.string().uuid().optional(),
  })
  .strict();
export type ConsumerLoginInput = z.infer<typeof consumerLoginSchema>;

export const consumerForgotPasswordSchema = z
  .object({
    email: z.string().trim().toLowerCase().email('E-mail inválido').max(254),
    redirectTo: z.string().trim().max(500).optional(),
  })
  .strict();
export type ConsumerForgotPasswordInput = z.infer<typeof consumerForgotPasswordSchema>;

export const consumerRefreshSchema = z
  .object({
    refreshToken: z.string().trim().min(10, 'Refresh token inválido').max(4096),
    jarId: z.string().uuid().optional(),
    jarGen: z.number().int().min(1).optional(),
  })
  .strict();
export type ConsumerRefreshInput = z.infer<typeof consumerRefreshSchema>;

export const consumerJarCheckSchema = z
  .object({
    jarId: z.string().uuid(),
    jarGen: z.number().int().min(1),
    accessToken: z.string().trim().min(20).max(8192),
  })
  .strict();
export type ConsumerJarCheckInput = z.infer<typeof consumerJarCheckSchema>;

export const consumerVerifyCallbackSchema = z
  .object({
    code: z.string().trim().min(6).max(512).optional(),
    tokenHash: z.string().trim().min(16).max(512).optional(),
    accessToken: z.string().trim().min(20).max(8192).optional(),
    refreshToken: z.string().trim().min(10).max(4096).optional(),
    type: z.enum(['signup', 'recovery', 'email', 'magiclink']).optional(),
    jarId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.code && !v.tokenHash && !v.accessToken) {
      ctx.addIssue({
        code: 'custom',
        message: 'Parâmetros de confirmação ou recuperação ausentes',
      });
    }
  });
export type ConsumerVerifyCallbackInput = z.infer<typeof consumerVerifyCallbackSchema>;

export const consumerUpdatePasswordSchema = z
  .object({
    password: z
      .string()
      .min(8, 'A senha deve ter pelo menos 8 caracteres')
      .max(128, 'Senha muito longa'),
    currentPassword: z
      .string()
      .min(1, 'Senha atual obrigatória')
      .max(128, 'Senha muito longa')
      .optional(),
    jarId: z.string().uuid().optional(),
  })
  .strict();
export type ConsumerUpdatePasswordInput = z.infer<typeof consumerUpdatePasswordSchema>;

export const consumerLogoutSchema = z
  .object({
    scope: z.enum(['local', 'global']).optional().default('local'),
    jarId: z.string().uuid().optional(),
  })
  .strict();
export type ConsumerLogoutInput = z.infer<typeof consumerLogoutSchema>;

export const consumerDeactivateAccountSchema = z
  .object({
    anonymize: z.boolean().optional().default(true),
  })
  .strict();
export type ConsumerDeactivateAccountInput = z.infer<typeof consumerDeactivateAccountSchema>;

export const consumerProfileUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Nome completo obrigatório').max(160).optional(),
    phone: consumerPhoneOptionalSchema,
    marketingOptIn: z.boolean().optional(),
    whatsappOptIn: z.boolean().optional(),
    pushOptIn: z.boolean().optional(),
  })
  .strict();
export type ConsumerProfileUpdateInput = z.infer<typeof consumerProfileUpdateSchema>;

export const consumerAddressInputSchema = z
  .object({
    label: z.string().trim().min(1, 'Identificação obrigatória').max(60),
    zipCode: z
      .string()
      .trim()
      .transform((value) => (normalizeCEP(value) ?? '').replace(/\D/g, ''))
      .refine((value) => /^\d{8}$/.test(value), 'CEP deve conter 8 dígitos'),
    street: z.string().trim().min(2, 'Rua obrigatória').max(160),
    number: z.string().trim().min(1, 'Número obrigatório').max(30),
    complement: z
      .string()
      .trim()
      .max(100)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v ?? null)),
    neighborhood: z.string().trim().min(2, 'Bairro obrigatório').max(100),
    city: z.string().trim().min(2, 'Cidade obrigatória').max(100),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => (BRAZILIAN_UFS as readonly string[]).includes(v), 'UF inválida'),
    reference: z
      .string()
      .trim()
      .max(250)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v ?? null)),
    isDefault: z.boolean().optional().default(false),
  })
  .strict();
export type ConsumerAddressInput = z.infer<typeof consumerAddressInputSchema>;

const uuidSchema = z.string().uuid();
const centsSchema = z.number().int().min(0).max(100000000);
const requiredConsumerPhone = z
  .string()
  .trim()
  .transform((value) => normalizeBrazilianPhone(value) ?? '')
  .refine((value) => /^[0-9]{10,13}$/.test(value), 'Telefone inválido');

export const claimGuestOrderSchema = z
  .object({
    publicToken: uuidSchema,
    confirmPhone: requiredConsumerPhone.optional(),
    claimProof: z.string().trim().min(20).max(1024).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.claimProof && !v.confirmPhone) {
      ctx.addIssue({
        code: 'custom',
        message: 'Prova de titularidade ou telefone de confirmação obrigatório',
      });
    }
  });
export type ClaimGuestOrderInput = z.infer<typeof claimGuestOrderSchema>;

export function normalizeBrazilianMobileDigits(raw: string): string | null {
  const digits = normalizeBrazilianPhone(raw);
  if (!digits) return null;
  const local = digits.startsWith('55') && (digits.length === 12 || digits.length === 13)
    ? digits.slice(2)
    : digits;
  // Celular brasileiro válido: DDD (2 dígitos, 11-99) + 9 + 8 dígitos = 11 dígitos
  if (!/^[1-9][0-9]9[0-9]{8}$/.test(local)) {
    return null;
  }
  return `55${local}`;
}

export function normalizeBrazilianMobileE164(raw: string): string | null {
  const digits = normalizeBrazilianMobileDigits(raw);
  return digits ? `+${digits}` : null;
}

const requiredBrazilianMobileDigits = z
  .string()
  .trim()
  .transform((value) => normalizeBrazilianMobileDigits(value) ?? '')
  .refine((value) => /^55[1-9][0-9]9[0-9]{8}$/.test(value), 'Informe um número de celular válido com DDD');

export const whatsappChannelRoutingModeSchema = z.enum(['automatic', 'store_only', 'central_only']);
export type WhatsappChannelRoutingMode = z.infer<typeof whatsappChannelRoutingModeSchema>;

export const consumerPhoneOtpSendSchema = z
  .object({
    phone: requiredBrazilianMobileDigits,
    tenantSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    storeSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    acceptPrivacy: z.literal(true, {
      errorMap: () => ({
        message: 'Confirme ciência da política de privacidade para receber o código de acesso',
      }),
    }),
  })
  .strict();
export type ConsumerPhoneOtpSendInput = z.infer<typeof consumerPhoneOtpSendSchema>;

export const consumerPhoneOtpVerifySchema = z
  .object({
    phone: requiredBrazilianMobileDigits,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Informe o código de 6 dígitos enviado no WhatsApp'),
    tenantSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    storeSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    fullName: z
      .string()
      .trim()
      .min(2, 'Nome deve ter pelo menos 2 caracteres')
      .max(160)
      .optional(),
    marketingOptIn: z.boolean().optional().default(false),
    whatsappOptIn: z.boolean().optional().default(false),
    pushOptIn: z.boolean().optional().default(false),
    jarId: z.string().uuid().optional(),
    claimOrder: z
      .object({
        publicToken: uuidSchema,
        claimProof: z.string().trim().min(20).max(1024),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ConsumerPhoneOtpVerifyInput = z.infer<typeof consumerPhoneOtpVerifySchema>;

export const consumerLinkPhoneSendSchema = z
  .object({
    phone: requiredBrazilianMobileDigits,
    tenantSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    storeSlug: z.string().trim().min(1, 'Loja inválida').max(80),
  })
  .strict();
export type ConsumerLinkPhoneSendInput = z.infer<typeof consumerLinkPhoneSendSchema>;

export const consumerLinkPhoneVerifySchema = z
  .object({
    phone: requiredBrazilianMobileDigits,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Informe o código de 6 dígitos enviado no WhatsApp'),
    tenantSlug: z.string().trim().min(1, 'Loja inválida').max(80),
    storeSlug: z.string().trim().min(1, 'Loja inválida').max(80),
  })
  .strict();
export type ConsumerLinkPhoneVerifyInput = z.infer<typeof consumerLinkPhoneVerifySchema>;

export const authenticatedCheckoutInputSchema = z
  .object({
    idempotencyKey: uuidSchema,
    whatsappConsent: whatsappConsentSchema,
    expectedSubtotalCents: centsSchema,
    expectedDeliveryFeeCents: centsSchema.optional(),
    customer: z
      .object({
        name: z.string().trim().min(2).max(160),
        phone: requiredConsumerPhone,
      })
      .strict(),
    fulfillmentType: z.enum(['delivery', 'pickup']),
    deliveryZoneId: uuidSchema.optional(),
    deliveryQuoteId: uuidSchema.optional(),
    deliveryAddress: z
      .object({
        zipCode: z.string().trim().min(3).max(20),
        street: z.string().trim().min(2).max(160),
        number: z.string().trim().min(1).max(30),
        complement: z.string().trim().max(100).optional(),
        neighborhood: z.string().trim().min(2).max(100),
        city: z.string().trim().min(2).max(100),
        state: z
          .string()
          .trim()
          .regex(/^[A-Za-z]{2}$/, 'UF inválida')
          .transform((val) => val.toUpperCase())
          .optional(),
        reference: z.string().trim().max(250).optional(),
      })
      .strict()
      .optional(),
    paymentMethod: z.enum(['cash', 'card', 'pix']),
    changeForCents: centsSchema.optional(),
    couponCode: z.string().trim().min(3).max(32).optional(),
    cashbackRedeemedCents: z.number().int().min(1).max(100000000).optional(),
    pointsRewardId: uuidSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    items: z.array(checkoutItemInputSchema).min(1).max(30),
    conversion: checkoutConversionContextSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.fulfillmentType === 'delivery' &&
      (!value.deliveryAddress || (!value.deliveryZoneId && !value.deliveryQuoteId))
    ) {
      ctx.addIssue({ code: 'custom', message: 'Entrega exige zona e endereço' });
    }
    if (
      value.fulfillmentType === 'delivery' &&
      value.deliveryQuoteId &&
      !value.deliveryZoneId &&
      value.expectedDeliveryFeeCents === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Confirmação geográfica exige confirmação da taxa de entrega cotada',
      });
    }
    if (
      value.fulfillmentType === 'pickup' &&
      (value.deliveryZoneId ||
        value.deliveryQuoteId ||
        value.deliveryAddress ||
        value.expectedDeliveryFeeCents !== undefined)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Retirada não usa endereço' });
    }
    if (value.paymentMethod !== 'cash' && value.changeForCents !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Troco é exclusivo para dinheiro' });
    }
    const benefitsCount =
      (value.couponCode ? 1 : 0) +
      (value.cashbackRedeemedCents ? 1 : 0) +
      (value.pointsRewardId ? 1 : 0);
    if (benefitsCount > 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Escolha apenas um benefício por pedido: cupom, cashback ou recompensa em pontos',
      });
    }
  });
export type AuthenticatedCheckoutInput = z.infer<typeof authenticatedCheckoutInputSchema>;

export const consumerReviewInputSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
    comment: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v ?? null)),
  })
  .strict();
export type ConsumerReviewInput = z.infer<typeof consumerReviewInputSchema>;

export const consumerAfterSalesCreateSchema = z
  .object({
    orderId: uuidSchema.optional(),
    requestType: z.enum(['cancellation_request', 'support', 'refund_inquiry']),
    subject: z.string().trim().min(2, 'Assunto obrigatório').max(120),
    message: z.string().trim().min(5, 'Descreva sua solicitação').max(1000),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.requestType === 'cancellation_request' || value.requestType === 'refund_inquiry') &&
      !value.orderId
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Selecione o pedido relacionado à solicitação',
      });
    }
  });
export type ConsumerAfterSalesCreateInput = z.infer<typeof consumerAfterSalesCreateSchema>;

export const merchantAfterSalesUpdateSchema = z
  .object({
    status: z.enum(['in_review', 'resolved', 'rejected']),
    merchantResponse: z.string().trim().min(2, 'Informe uma resposta').max(1000),
  })
  .strict();
export type MerchantAfterSalesUpdateInput = z.infer<typeof merchantAfterSalesUpdateSchema>;
