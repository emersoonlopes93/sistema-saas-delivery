import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { TeamService } from './team.service.js';

@Controller('team')
export class TeamController {
  constructor(private readonly teamService: TeamService) {}

  @Get()
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  list(@CurrentTenant() tenant: any) {
    return this.teamService.listTeam(tenant.id);
  }

  @Post('invitations')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  createInvitation(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    return this.teamService.createInvitation(tenant.id, user.id, tenant.role, body);
  }

  @Delete('invitations/:id')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  revokeInvitation(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.teamService.revokeInvitation(tenant.id, user.id, tenant.role, id);
  }

  @Patch('members/:userId')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  updateMember(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.teamService.updateMember(tenant.id, user.id, tenant.role, userId, body);
  }

  @Post('members/:userId/link-employee')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  linkMemberToEmployee(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.teamService.linkMemberToEmployee(tenant.id, user.id, userId, body);
  }

  @Post('invitations/:id/link-employee')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  linkInvitationToEmployee(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.teamService.linkInvitationToEmployee(tenant.id, user.id, id, body);
  }

  @Post('members/:userId/create-employee')
  @UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
  @RequirePermissions(Permissions.EMPLOYEES_MANAGE)
  createEmployeeFromMember(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.teamService.createEmployeeFromMember(tenant.id, user.id, tenant.role, userId, body);
  }

  @Get('invitations/preview')
  preview(@Query('token') token = '') {
    return this.teamService.previewInvitation(token);
  }

  @Post('invitations/accept')
  @UseGuards(AuthGuard)
  accept(@CurrentUser() user: any, @Body() body: unknown) {
    const fullName =
      typeof user?.userMetadata?.full_name === 'string' ? user.userMetadata.full_name : undefined;
    return this.teamService.acceptInvitation(user.id, user.email, fullName, body);
  }
}

