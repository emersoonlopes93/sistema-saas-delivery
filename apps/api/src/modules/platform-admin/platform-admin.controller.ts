import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { PlatformPermissions } from '@saas/contracts';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import {
  PlatformAuthGuard,
  type PlatformAuthenticatedUser,
} from '../../core/guards/platform-auth.guard.js';
import {
  PlatformPermissionsGuard,
  RequirePlatformPermissions,
  RequirePrivilegedMfa,
} from '../../core/guards/platform-permissions.guard.js';
import { PlatformBillingService } from './platform-billing.service.js';
import { PlatformPlansService } from './platform-plans.service.js';
import { PlatformSettingsService } from './platform-settings.service.js';
import { PlatformStaffService } from './platform-staff.service.js';
import { PlatformSubscriptionsService } from './platform-subscriptions.service.js';
import { PlatformSupportService } from './platform-support.service.js';
import { PlatformTenantsService } from './platform-tenants.service.js';

@Controller('platform/invites')
@UseGuards(AuthGuard)
export class PlatformInviteAcceptController {
  constructor(private readonly staffService: PlatformStaffService) { }

  @Post('accept')
  acceptInvite(@Req() req: any, @Body() body: unknown) {
    return this.staffService.acceptInvite(req.user.id, req.user.email, body);
  }
}

@Controller('platform')
@UseGuards(PlatformAuthGuard, PlatformPermissionsGuard)
export class PlatformAdminController {
  constructor(
    private readonly staffService: PlatformStaffService,
    private readonly tenantsService: PlatformTenantsService,
    private readonly plansService: PlatformPlansService,
    private readonly subscriptionsService: PlatformSubscriptionsService,
    private readonly billingService: PlatformBillingService,
    private readonly supportService: PlatformSupportService,
    private readonly settingsService: PlatformSettingsService,
  ) { }

  private actor(req: any): PlatformAuthenticatedUser {
    return req.platformUser as PlatformAuthenticatedUser;
  }

  /* ---- Identidade e Dashboard ---- */

  @Get('me')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  @RequirePrivilegedMfa(false)
  getMe(@Req() req: any) {
    return this.staffService.getMe(this.actor(req));
  }

  @Get('dashboard')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  getDashboard(@Req() req: any) {
    return this.settingsService.getDashboardSummary(this.actor(req));
  }

  /* ---- Equipe da Plataforma (RBAC + MFA) ---- */

  @Get('staff')
  @RequirePlatformPermissions(PlatformPermissions.PLATFORM_USERS_MANAGE)
  listStaff() {
    return this.staffService.listStaff();
  }

  @Post('staff/invitations')
  @RequirePlatformPermissions(PlatformPermissions.PLATFORM_USERS_MANAGE)
  inviteStaff(@Req() req: any, @Body() body: unknown) {
    return this.staffService.inviteStaff(this.actor(req), body, req.correlationId);
  }

  @Delete('staff/invitations/:invitationId')
  @RequirePlatformPermissions(PlatformPermissions.PLATFORM_USERS_MANAGE)
  revokeInvite(@Req() req: any, @Param('invitationId', ParseUUIDPipe) invitationId: string) {
    return this.staffService.revokeInvitation(this.actor(req), invitationId, req.correlationId);
  }

  @Patch('staff/:platformUserId')
  @RequirePlatformPermissions(PlatformPermissions.PLATFORM_USERS_MANAGE)
  updateStaff(
    @Req() req: any,
    @Param('platformUserId', ParseUUIDPipe) platformUserId: string,
    @Body() body: unknown,
  ) {
    return this.staffService.updateStaff(
      this.actor(req),
      platformUserId,
      body,
      req.correlationId,
    );
  }

  /* ---- Tenants & Lojas ---- */

  @Get('signup-leads')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_MANAGE)
  @RequirePrivilegedMfa()
  listSignupLeads(@Query('offset') offset?: string) {
    return this.tenantsService.listSignupLeads(offset);
  }

  @Get('tenant-options')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  @RequirePrivilegedMfa()
  lookupBillingTenants(@Query('search') search?: string, @Query('limit') limit?: string) {
    return this.tenantsService.findBillingTenantOptions(search, limit ? Number(limit) : undefined);
  }

  @Get('tenants')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  listTenants(
    @Req() req: any,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('subscriptionStatus') subscriptionStatus?: string,
    @Query('planCode') planCode?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.tenantsService.listTenants(this.actor(req), {
      search,
      status,
      subscriptionStatus,
      planCode,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('tenants/:tenantId')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  getTenantDetail(@Req() req: any, @Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.tenantsService.getTenantDetail(this.actor(req), tenantId);
  }

  /* ---- Assinaturas ---- */

  @Post('tenants/:tenantId/subscription')
  @RequirePlatformPermissions(PlatformPermissions.SUBSCRIPTIONS_MANAGE)
  manageSubscription(
    @Req() req: any,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: unknown,
  ) {
    return this.subscriptionsService.manageSubscription(
      this.actor(req),
      tenantId,
      body,
      req.correlationId,
    );
  }

  /* ---- Planos & Versões Comerciais ---- */

  @Get('plans')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_VIEW)
  listPlans() {
    return this.plansService.listPlans();
  }

  @Post('plans')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  createPlan(@Req() req: any, @Body() body: unknown) {
    return this.plansService.createPlan(this.actor(req), body, req.correlationId);
  }

  @Post('plans/simulate')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  simulatePlan(@Body() body: unknown) {
    return this.plansService.simulate(body);
  }

  @Post('plans/:planId/versions')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  createPlanVersion(
    @Req() req: any,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() body: unknown,
  ) {
    return this.plansService.createPlanVersion(this.actor(req), planId, body, req.correlationId);
  }

  @Post('plans/:planId/versions/:versionId/activate')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  activatePlanVersion(
    @Req() req: any,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: { reason?: string },
  ) {
    return this.plansService.transitionPlanVersion(
      this.actor(req),
      planId,
      versionId,
      'active',
      body?.reason ?? 'Ativação comercial de versão de plano',
      req.correlationId,
    );
  }

  @Post('plans/:planId/versions/:versionId/retire')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  retirePlanVersion(
    @Req() req: any,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: { reason?: string },
  ) {
    return this.plansService.transitionPlanVersion(
      this.actor(req),
      planId,
      versionId,
      'retired',
      body?.reason ?? 'Desativação comercial de versão de plano',
      req.correlationId,
    );
  }

  @Patch('plans/:planId/status')
  @RequirePlatformPermissions(PlatformPermissions.PLANS_MANAGE)
  setPlanStatus(
    @Req() req: any,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() body: { isActive: boolean; reason: string },
  ) {
    return this.plansService.setPlanCommercialStatus(
      this.actor(req),
      planId,
      Boolean(body?.isActive),
      body?.reason ?? '',
      req.correlationId,
    );
  }

  /* ---- Billing, Faturas & Financeiro da Plataforma ---- */

  @Get('billing/reconciliation')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  listBillingReconciliation() {
    return this.billingService.listReconciliation();
  }

  @Post('billing/reconciliation/:id/resolve')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  resolveBillingReconciliation(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billingService.resolveReconciliation(this.actor(req), id, body, req.correlationId);
  }

  @Post('billing/invoices/:id/refund-credits')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  approveSaasRefundCredit(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.billingService.approveRefundCredit(this.actor(req), id, body, req.correlationId);
  }

  @Get('billing/invoices')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_VIEW)
  listInvoices(
    @Query('competence') competence?: string,
    @Query('status') status?: string,
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.billingService.listInvoices({
      competence,
      status,
      tenantId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('billing/invoices/:invoiceId')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_VIEW)
  getInvoiceDetail(@Param('invoiceId', ParseUUIDPipe) invoiceId: string) {
    return this.billingService.getInvoiceDetail(invoiceId);
  }

  @Post('billing/generate')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  generateBilling(@Req() req: any, @Body() body: unknown) {
    return this.billingService.generateOrRecalculateInvoice(
      this.actor(req),
      body,
      req.correlationId,
    );
  }

  @Post('billing/invoices/:invoiceId/review')
  @RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
  reviewInvoice(
    @Req() req: any,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: unknown,
  ) {
    return this.billingService.reviewInvoice(this.actor(req), invoiceId, body, req.correlationId);
  }

  @Get('finance/overview')
  @RequirePlatformPermissions(PlatformPermissions.REVENUE_VIEW)
  getFinanceOverview(@Query('competence') competence?: string) {
    return this.billingService.getPlatformFinanceOverview(competence);
  }

  @Post('finance/commission-rules')
  @RequirePlatformPermissions(PlatformPermissions.COMMISSIONS_MANAGE)
  createCommissionRule(@Req() req: any, @Body() body: unknown) {
    return this.billingService.createCommissionRuleVersion(
      this.actor(req),
      body,
      req.correlationId,
    );
  }

  @Get('finance/mercadopago/accounts')
  @RequirePlatformPermissions(PlatformPermissions.REVENUE_VIEW)
  listMercadoPagoAccounts(@Query('environment') environment?: string) {
    return this.billingService.listMercadoPagoProviderAccounts(environment);
  }

  @Post('finance/mercadopago/accounts/:accountId/emergency-block')
  @RequirePlatformPermissions(PlatformPermissions.COMMISSIONS_MANAGE)
  setMercadoPagoEmergencyBlock(
    @Req() req: any,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: { blocked?: boolean; reason?: string },
  ) {
    return this.billingService.setMercadoPagoEmergencyBlock(
      this.actor(req),
      accountId,
      { blocked: Boolean(body?.blocked), reason: String(body?.reason ?? '') },
      req.correlationId,
    );
  }

  /* ---- Central de Suporte & Acesso Temporário ---- */

  @Get('support/tickets')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_VIEW)
  listSupportTickets(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('tenantId') tenantId?: string,
    @Query('assignedToMe') assignedToMe?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.supportService.listTickets(this.actor(req), {
      status,
      priority,
      tenantId,
      assignedToMe: assignedToMe === 'true',
      search,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('support/tickets/:ticketId')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_VIEW)
  getSupportTicketDetail(@Param('ticketId', ParseUUIDPipe) ticketId: string) {
    return this.supportService.getTicketDetail(ticketId);
  }

  @Post('support/tickets/:ticketId/reply')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_MANAGE)
  replySupportTicket(
    @Req() req: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.replyTicket(this.actor(req), ticketId, body, req.correlationId);
  }

  @Patch('support/tickets/:ticketId')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_MANAGE)
  updateSupportTicket(
    @Req() req: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.updateTicket(this.actor(req), ticketId, body, req.correlationId);
  }

  @Get('support/tickets/:ticketId/attachments/:attachmentId/download-url')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_VIEW)
  getSupportAttachmentUrl(
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.supportService.getAttachmentDownloadUrl(ticketId, attachmentId);
  }

  @Get('support/access-grants')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_TICKETS_VIEW)
  listAccessGrants(@Query('status') status?: string, @Query('tenantId') tenantId?: string) {
    return this.supportService.listSupportAccessGrants({ status, tenantId });
  }

  @Post('support/access-grants')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_REQUEST)
  requestAccessGrant(@Req() req: any, @Body() body: unknown) {
    return this.supportService.requestSupportAccess(this.actor(req), body, req.correlationId);
  }

  @Post('support/access-grants/:grantId/decide')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  decideAccessGrant(
    @Req() req: any,
    @Param('grantId', ParseUUIDPipe) grantId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.decideSupportAccess(
      this.actor(req),
      grantId,
      body,
      req.correlationId,
    );
  }

  @Post('support/access-grants/:grantId/revoke')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  revokeAccessGrant(
    @Req() req: any,
    @Param('grantId', ParseUUIDPipe) grantId: string,
    @Body() body: { reason?: string },
  ) {
    return this.supportService.revokeSupportAccess(
      this.actor(req),
      grantId,
      body?.reason ?? 'Revogado pelo administrador',
      req.correlationId,
    );
  }

  @Post('support/tenants/:tenantId/owner-inspect')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  inspectTenantAsOwner(
    @Req() req: any,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.inspectTenantAsOwner(
      this.actor(req),
      tenantId,
      body,
      req.correlationId,
    );
  }

  @Post('support/tenants/:tenantId/owner-workspace')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  inspectOwnerWorkspace(
    @Req() req: any,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.inspectOwnerWorkspace(
      this.actor(req),
      tenantId,
      body,
      req.correlationId,
    );
  }

  @Get('support/tenants/:tenantId/inspect')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_REQUEST)
  inspectTenantWithGrant(
    @Req() req: any,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query('grantId', ParseUUIDPipe) grantId: string,
  ) {
    return this.supportService.inspectTenantWithGrant(
      this.actor(req),
      tenantId,
      grantId,
      req.correlationId,
    );
  }

  /* ---- Auditoria & Configurações ---- */

  @Get('audit')
  @RequirePlatformPermissions(PlatformPermissions.AUDIT_VIEW)
  listAuditLogs(
    @Query('action') action?: string,
    @Query('entityType') entityType?: string,
    @Query('tenantId') tenantId?: string,
    @Query('correlationId') correlationId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.settingsService.listAuditLogs({
      action,
      entityType,
      tenantId,
      correlationId,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('settings')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  getSettings() {
    return this.settingsService.getSettings();
  }

  @Put('settings')
  @RequirePlatformPermissions(PlatformPermissions.FEATURE_FLAGS_MANAGE)
  updateSettings(@Req() req: any, @Body() body: unknown) {
    return this.settingsService.updateSettings(this.actor(req), body, req.correlationId);
  }
}
