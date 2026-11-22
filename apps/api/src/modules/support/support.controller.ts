import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { SupportService } from './support.service.js';

@Controller('support')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class SupportController {
  constructor(private readonly supportService: SupportService) { }

  @Get('tickets')
  @RequirePermissions(Permissions.STORE_VIEW)
  listTickets(
    @CurrentTenant() tenant: any,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.supportService.listTenantTickets(tenant.id, {
      status,
      search,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Post('tickets')
  @RequirePermissions(Permissions.STORE_VIEW)
  createTicket(@CurrentTenant() tenant: any, @CurrentUser() user: any, @Req() req: any, @Body() body: unknown) {
    const headerStoreId = typeof req.headers?.['x-store-id'] === 'string' ? req.headers['x-store-id'] : undefined;
    return this.supportService.createTenantTicket(tenant.id, headerStoreId, user.id, body, tenant.role);
  }

  @Get('tickets/:ticketId')
  @RequirePermissions(Permissions.STORE_VIEW)
  getTicketDetail(@CurrentTenant() tenant: any, @Param('ticketId', ParseUUIDPipe) ticketId: string) {
    return this.supportService.getTenantTicketDetail(tenant.id, ticketId);
  }

  @Post('tickets/:ticketId/messages')
  @RequirePermissions(Permissions.STORE_VIEW)
  addMessage(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.addTenantTicketMessage(tenant.id, ticketId, user.id, body);
  }

  @Post('tickets/:ticketId/reopen')
  @RequirePermissions(Permissions.STORE_VIEW)
  reopenTicket(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.reopenTenantTicket(tenant.id, ticketId, user.id, body);
  }

  @Post('tickets/:ticketId/attachments')
  @RequirePermissions(Permissions.STORE_VIEW)
  uploadAttachment(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() body: unknown,
  ) {
    return this.supportService.uploadTenantAttachment(tenant.id, ticketId, user.id, body);
  }

  @Get('tickets/:ticketId/attachments/:attachmentId/download-url')
  @RequirePermissions(Permissions.STORE_VIEW)
  getAttachmentUrl(
    @CurrentTenant() tenant: any,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    return this.supportService.getTenantAttachmentDownloadUrl(tenant.id, ticketId, attachmentId);
  }
}

@Controller('billing')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class TenantBillingController {
  constructor(private readonly supportService: SupportService) { }

  @Get('subscription-overview')
  @RequirePermissions(Permissions.TENANT_VIEW)
  getOverview(@CurrentTenant() tenant: any) {
    return this.supportService.getTenantSubscriptionOverview(tenant.id);
  }
}
