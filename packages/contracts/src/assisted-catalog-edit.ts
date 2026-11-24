import { z } from 'zod';
import type { PlatformRole } from './saas-admin.js';

/**
 * MVP-15B.3-A: pure contracts and authorization policy.
 * NO route, DB grant, tenant membership, impersonation or mutation is enabled here.
 * Server-side callers MUST obtain all identity, membership, consent and session
 * records from trusted authentication and the database, never request headers.
 */
export const MAX_ASSISTED_CATALOG_EDIT_MINUTES = 30;
export const DEFAULT_ASSISTED_CATALOG_EDIT_MINUTES = 15;

/** Only catalogue mutations explicitly included in a tenant-approved grant. */
export const assistedCatalogEditActionEnum = z.enum([
  'catalog.category.create',
  'catalog.category.update',
  'catalog.product.create',
  'catalog.product.update',
  'catalog.variant.create',
  'catalog.variant.update',
  'catalog.modifier_group.create',
  'catalog.modifier_group.update',
  'catalog.modifier_option.create',
  'catalog.modifier_option.update',
  'catalog.image.upload',
  'catalog.image.remove',
]);
export type AssistedCatalogEditAction = z.infer<typeof assistedCatalogEditActionEnum>;
export const ASSISTED_CATALOG_EDIT_ACTIONS: readonly AssistedCatalogEditAction[] =
  assistedCatalogEditActionEnum.options;

export const ASSISTED_CATALOG_ACTION_DETAILS: Record<
  AssistedCatalogEditAction,
  { label: string; consequence: string; commercialImpact: 'organization' | 'price' | 'media' }
> = {
  'catalog.category.create': {
    label: 'Criar categoria',
    consequence: 'Cria nova categoria visível no catálogo compartilhado entre todas as unidades do tenant.',
    commercialImpact: 'organization',
  },
  'catalog.category.update': {
    label: 'Editar categoria',
    consequence: 'Altera nome, slug, descrição ou ordem em todas as lojas (não altera ativação/disponibilidade).',
    commercialImpact: 'organization',
  },
  'catalog.product.create': {
    label: 'Criar produto (sempre rascunho)',
    consequence: 'Cria novo produto exclusivamente como rascunho (draft); não publica nem altera preços.',
    commercialImpact: 'organization',
  },
  'catalog.product.update': {
    label: 'Editar dados do produto',
    consequence: 'Altera nome, descrição, código interno ou categoria em todas as lojas; nunca publica nem muda status.',
    commercialImpact: 'organization',
  },
  'catalog.variant.create': {
    label: 'Criar tamanho/variação',
    consequence: 'IMPACTO COMERCIAL: define preço-base inicial (R$) e SKU no catálogo compartilhado (disponibilidade por loja permanece desativada).',
    commercialImpact: 'price',
  },
  'catalog.variant.update': {
    label: 'Editar tamanho/variação e preço-base',
    consequence: 'IMPACTO COMERCIAL CRÍTICO: altera preço-base (R$), nome, SKU e ordem em TODAS as lojas (não altera ativação).',
    commercialImpact: 'price',
  },
  'catalog.modifier_group.create': {
    label: 'Criar grupo de complementos',
    consequence: 'Cria grupo e regras de seleção mínimo/máximo/grátis compartilhados pela empresa.',
    commercialImpact: 'organization',
  },
  'catalog.modifier_group.update': {
    label: 'Editar grupo de complementos',
    consequence: 'Altera regras de seleção do grupo em todas as lojas vinculadas (não altera ativação).',
    commercialImpact: 'organization',
  },
  'catalog.modifier_option.create': {
    label: 'Criar opção de complemento',
    consequence: 'IMPACTO COMERCIAL: cria opção com preço adicional inicial (R$) compartilhada entre todas as lojas.',
    commercialImpact: 'price',
  },
  'catalog.modifier_option.update': {
    label: 'Editar opção de complemento e preço',
    consequence: 'IMPACTO COMERCIAL CRÍTICO: altera preço adicional (R$), nome e limite por item em TODAS as lojas (não altera ativação).',
    commercialImpact: 'price',
  },
  'catalog.image.upload': {
    label: 'Enviar/substituir foto do produto',
    consequence: 'Atualiza a imagem do produto no cardápio de todas as lojas com staging seguro e auditoria.',
    commercialImpact: 'media',
  },
  'catalog.image.remove': {
    label: 'Remover foto do produto',
    consequence: 'Remove a referência da imagem do produto em todas as lojas e agenda exclusão segura no Storage.',
    commercialImpact: 'media',
  },
};

const uniqueActions = z.array(assistedCatalogEditActionEnum).min(1).max(
  ASSISTED_CATALOG_EDIT_ACTIONS.length,
).refine((items) => new Set(items).size === items.length, 'Ações duplicadas não são permitidas.');

const uuid = z.string().uuid();
const iso = z.string().datetime({ offset: true });
const reason = z.string().trim().min(10).max(500);

/** Platform actor ID comes from platform auth, NOT from the request body. */
export const requestAssistedCatalogEditSchema = z.object({
  tenantId: uuid,
  storeId: uuid,
  // Product/category/variant/modifier entities in the current schema belong to
  // the TENANT, not one store. Consent must disclose cross-store impact.
  impactScope: z.literal('tenant_shared_catalog'),
  ticketId: uuid.nullable().optional(),
  reason,
  actions: uniqueActions,
  durationMinutes: z.number().int().min(5).max(MAX_ASSISTED_CATALOG_EDIT_MINUTES)
    .default(DEFAULT_ASSISTED_CATALOG_EDIT_MINUTES),
}).strict();
export type RequestAssistedCatalogEditInput = z.infer<typeof requestAssistedCatalogEditSchema>;

/**
 * Tenant approver identity, tenant, store, role, and decision timestamp are
 * resolved server-side; the client cannot declare itself the approving user.
 */
export const decideAssistedCatalogEditSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  approvedActions: uniqueActions.optional(),
  tenantSharedCatalogImpactAcknowledged: z.literal(true).optional(),
  durationMinutes: z.number().int().min(5).max(MAX_ASSISTED_CATALOG_EDIT_MINUTES).optional(),
  reason: z.string().trim().min(5).max(500).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.decision === 'approve') {
    if (!value.approvedActions) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvedActions'], message: 'Aprovação exige escopos explícitos.' });
    }
    if (!value.tenantSharedCatalogImpactAcknowledged) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenantSharedCatalogImpactAcknowledged'], message: 'É obrigatório reconhecer o impacto entre lojas.' });
    }
    if (value.durationMinutes === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['durationMinutes'], message: 'Aprovação exige duração explícita.' });
    }
  }
  if (value.decision === 'reject' && (!value.reason || value.approvedActions ||
      value.durationMinutes || value.tenantSharedCatalogImpactAcknowledged)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'Rejeição exige motivo e não aceita concessões.' });
  }
});
export type DecideAssistedCatalogEditInput = z.infer<typeof decideAssistedCatalogEditSchema>;

export const revokeAssistedCatalogEditSchema = z.object({
  reason: z.string().trim().min(5).max(500),
}).strict();

export const assistedCatalogEditRequestStateEnum = z.enum([
  'pending', 'approved', 'rejected', 'revoked', 'expired',
]);

export const assistedCatalogEditGrantSchema = z.object({
  id: uuid,
  requestId: uuid,
  tenantId: uuid,
  storeId: uuid,
  impactScope: z.literal('tenant_shared_catalog'),
  tenantSharedCatalogImpactAcknowledged: z.literal(true),
  requestedByPlatformUserId: uuid,
  approvedByTenantUserId: uuid,
  approverTenantRole: z.enum(['owner', 'admin']),
  requestedActions: uniqueActions,
  approvedActions: uniqueActions,
  requestedDurationMinutes: z.number().int().min(5).max(MAX_ASSISTED_CATALOG_EDIT_MINUTES),
  approvedAt: iso,
  expiresAt: iso,
  revokedAt: iso.nullable(),
  requestStatus: z.literal('approved'),
}).strict();
export type AssistedCatalogEditGrant = z.infer<typeof assistedCatalogEditGrantSchema>;

export const assistedCatalogEditSessionSchema = z.object({
  id: uuid,
  grantId: uuid,
  requestId: uuid,
  tenantId: uuid,
  storeId: uuid,
  actorPlatformUserId: uuid,
  impactScope: z.literal('tenant_shared_catalog'),
  scope: z.literal('catalog_edit'),
  status: z.literal('active'),
  actions: uniqueActions,
  createdAt: iso,
  expiresAt: iso,
  revokedAt: iso.nullable(),
}).strict();
export type AssistedCatalogEditSession = z.infer<typeof assistedCatalogEditSessionSchema>;

export const assistedCatalogEditAccessCheckSchema = z.object({
  tenantId: uuid,
  storeId: uuid,
  resourceTenantId: uuid,
  // Shared catalog rows have NO store_id. Passing a store-specific target is
  // a scope error, not a shortcut to cross-store consent.
  resourceStoreId: z.null(),
  impactScope: z.literal('tenant_shared_catalog'),
  action: assistedCatalogEditActionEnum,
}).strict();

export type CatalogEditDenyReason =
  | 'invalid_context'
  | 'platform_actor_not_authorized'
  | 'entitlement_or_establishment_inactive'
  | 'scope_mismatch'
  | 'invalid_consent'
  | 'expired_or_revoked'
  | 'action_not_granted';

export type CatalogEditDecision =
  | { allowed: true }
  | { allowed: false; reason: CatalogEditDenyReason };

const DENY = (reason: CatalogEditDenyReason): CatalogEditDecision => ({ allowed: false, reason });

/**
 * Called AFTER loading a live tenant membership under trusted tenant auth.
 * The request may never be approved by the platform actor or a tenant cashier.
 */
export function assessAssistedCatalogEditDecision(input: {
  approverUserId: string;
  approverTenantId: string;
  approverStoreIds: readonly string[];
  approverRole: string;
  approverMembershipActive: boolean;
  tenantActive: boolean;
  storeActive: boolean;
  request: RequestAssistedCatalogEditInput & { status: 'pending'; requestedByPlatformUserId: string };
  decision: DecideAssistedCatalogEditInput;
}): CatalogEditDecision {
  const { request, decision } = input;
  if (!requestAssistedCatalogEditSchema.safeParse({
    tenantId: request.tenantId, storeId: request.storeId,
    impactScope: request.impactScope, ticketId: request.ticketId, reason: request.reason,
    actions: request.actions, durationMinutes: request.durationMinutes,
  }).success) return DENY('invalid_context');
  if (request.status !== 'pending' || !input.tenantActive || !input.storeActive ||
      !input.approverMembershipActive || !['owner', 'admin'].includes(input.approverRole) ||
      input.approverUserId === request.requestedByPlatformUserId) return DENY('invalid_consent');
  if (input.approverTenantId !== request.tenantId ||
      !input.approverStoreIds.includes(request.storeId)) return DENY('scope_mismatch');
  if (!decideAssistedCatalogEditSchema.safeParse(decision).success) return DENY('invalid_consent');
  if (decision.decision === 'approve') {
    if (!decision.approvedActions || decision.approvedActions.some(a => !request.actions.includes(a)) ||
        (decision.durationMinutes ?? request.durationMinutes) > request.durationMinutes) {
      return DENY('action_not_granted');
    }
  }
  return { allowed: true };
}

/**
 * Advisory pure policy for server-side enforcement in a later milestone.
 * Database RPCs must also lock and re-check these facts in the SAME transaction
 * that mutates a catalog resource and inserts durable audit before commit.
 */
export function assessAssistedCatalogEditAccess(input: {
  platformActorId: string;
  platformRole: PlatformRole;
  platformAal: string | null;
  platformActorActive: boolean;
  tenantActive: boolean;
  storeActive: boolean;
  catalogEntitled: boolean;
  // Must be resolved from CURRENT server-side membership and durable audit.
  tenantApproverStillAuthorized: boolean;
  consentAuditConfirmed: boolean;
  operation: z.input<typeof assistedCatalogEditAccessCheckSchema>;
  grant: AssistedCatalogEditGrant;
  session: AssistedCatalogEditSession;
  now: Date;
}): CatalogEditDecision {
  if (!assistedCatalogEditAccessCheckSchema.safeParse(input.operation).success ||
      !assistedCatalogEditGrantSchema.safeParse(input.grant).success ||
      !assistedCatalogEditSessionSchema.safeParse(input.session).success ||
      !Number.isFinite(input.now.getTime())) return DENY('invalid_context');

  const { platformActorId, platformRole, platformAal, grant, session, operation: op } = input;
  if (platformRole !== 'platform_owner' || platformAal !== 'aal2' ||
      !input.platformActorActive || !platformActorId) return DENY('platform_actor_not_authorized');
  if (!input.tenantActive || !input.storeActive || !input.catalogEntitled) {
    return DENY('entitlement_or_establishment_inactive');
  }
  if (!input.tenantApproverStillAuthorized || !input.consentAuditConfirmed) {
    return DENY('invalid_consent');
  }
  if (session.actorPlatformUserId !== platformActorId ||
      grant.requestedByPlatformUserId !== platformActorId ||
      grant.requestId !== session.requestId || grant.id !== session.grantId ||
      grant.tenantId !== op.tenantId || session.tenantId !== op.tenantId ||
      grant.storeId !== op.storeId || session.storeId !== op.storeId ||
      grant.impactScope !== op.impactScope || session.impactScope !== op.impactScope ||
      op.resourceTenantId !== op.tenantId || op.resourceStoreId !== null) {
    return DENY('scope_mismatch');
  }
  if (grant.approvedByTenantUserId === platformActorId ||
      (grant.approverTenantRole !== 'owner' && grant.approverTenantRole !== 'admin')) {
    return DENY('invalid_consent');
  }
  if (grant.approvedActions.some(a => !grant.requestedActions.includes(a)) ||
      session.actions.some(a => !grant.approvedActions.includes(a))) return DENY('invalid_consent');

  const approvedAt = Date.parse(grant.approvedAt);
  const grantExpires = Date.parse(grant.expiresAt);
  const createdAt = Date.parse(session.createdAt);
  const sessionExpires = Date.parse(session.expiresAt);
  if (![approvedAt, grantExpires, createdAt, sessionExpires].every(Number.isFinite) ||
      grantExpires <= approvedAt ||
      grantExpires - approvedAt > grant.requestedDurationMinutes * 60_000 ||
      createdAt < approvedAt ||
      sessionExpires > grantExpires ||
      sessionExpires <= createdAt ||
      sessionExpires - createdAt > MAX_ASSISTED_CATALOG_EDIT_MINUTES * 60_000) {
    return DENY('invalid_consent');
  }
  if (grant.revokedAt || session.revokedAt ||
      input.now.getTime() < createdAt || input.now.getTime() >= grantExpires ||
      input.now.getTime() >= sessionExpires) return DENY('expired_or_revoked');

  if (!grant.approvedActions.includes(op.action) || !session.actions.includes(op.action)) {
    return DENY('action_not_granted');
  }
  return { allowed: true };
}
