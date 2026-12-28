import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  approveSettlementSchema,
  cancelEmployeeItemSchema,
  createCompensationRuleSchema,
  createEmployeeAdvanceSchema,
  createEmployeeEntrySchema,
  createEmployeeSchema,
  inviteEmployeeAccessSchema,
  linkEmployeeAccessSchema,
  listEmployeeAdvancesQuerySchema,
  listEmployeeEntriesQuerySchema,
  listEmployeesQuerySchema,
  listSettlementsQuerySchema,
  offboardEmployeeSchema,
  payEmployeeAdvanceSchema,
  paySettlementSchema,
  previewSettlementSchema,
  updateEmployeeAccessSchema,
  updateEmployeeSchema,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { EmployeesService } from './employees.service.js';

function parseOrThrow<T>(schema: { safeParse: (d: unknown) => any }, data: unknown, msg: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error?.issues?.[0]?.message || msg);
  }
  return parsed.data as T;
}

@Controller('employees')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get('overview')
  @RequirePermissions(Permissions.EMPLOYEES_VIEW)
  getOverview(@Req() req: any) {
    const canViewCompensation = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.employeesService.getOverview(req.tenant.id, req.store.id, canViewCompensation);
  }

  @Get('entries')
  @RequirePermissions(Permissions.EMPLOYEES_COMPENSATION_VIEW)
  listEntries(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listEmployeeEntriesQuerySchema, query, 'Filtros de lançamentos inválidos');
    return this.employeesService.listEntries(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('entries')
  @RequirePermissions(Permissions.EMPLOYEES_ENTRIES_MANAGE)
  createEntry(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createEmployeeEntrySchema, body, 'Dados do lançamento inválidos');
    return this.employeesService.createEntry(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Post('entries/:id/cancel')
  @RequirePermissions(Permissions.EMPLOYEES_ENTRIES_MANAGE)
  cancelEntry(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(cancelEmployeeItemSchema, body, 'Motivo de cancelamento inválido');
    return this.employeesService.cancelEntry(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }

  @Get('advances')
  @RequirePermissions(Permissions.EMPLOYEES_COMPENSATION_VIEW)
  listAdvances(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listEmployeeAdvancesQuerySchema, query, 'Filtros de vales inválidos');
    return this.employeesService.listAdvances(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('advances')
  @RequirePermissions(Permissions.EMPLOYEES_ENTRIES_MANAGE)
  createAdvance(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createEmployeeAdvanceSchema, body, 'Dados do vale inválidos');
    return this.employeesService.createAdvance(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Post('advances/:id/pay')
  @RequirePermissions(Permissions.EMPLOYEES_PAYMENTS_MANAGE)
  payAdvance(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(payEmployeeAdvanceSchema, body, 'Dados de pagamento inválidos');
    return this.employeesService.payAdvance(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }

  @Post('advances/:id/cancel')
  @RequirePermissions(Permissions.EMPLOYEES_ENTRIES_MANAGE)
  cancelAdvance(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(cancelEmployeeItemSchema, body, 'Motivo de cancelamento inválido');
    return this.employeesService.cancelAdvance(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }

  @Get('settlements')
  @RequirePermissions(Permissions.EMPLOYEES_COMPENSATION_VIEW)
  listSettlements(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listSettlementsQuerySchema, query, 'Filtros de acertos inválidos');
    return this.employeesService.listSettlements(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('settlements/preview')
  @RequirePermissions(Permissions.EMPLOYEES_COMPENSATION_VIEW)
  previewSettlement(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(previewSettlementSchema, body, 'Parâmetros da prévia inválidos');
    return this.employeesService.previewSettlement(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('settlements')
  @RequirePermissions(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE)
  approveSettlement(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(approveSettlementSchema, body, 'Dados do fechamento inválidos');
    return this.employeesService.approveSettlement(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Post('settlements/:id/pay')
  @RequirePermissions(Permissions.EMPLOYEES_PAYMENTS_MANAGE)
  paySettlement(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(paySettlementSchema, body, 'Dados de pagamento inválidos');
    return this.employeesService.paySettlement(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }

  @Post('settlements/:id/cancel')
  @RequirePermissions(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE)
  cancelSettlement(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(cancelEmployeeItemSchema, body, 'Motivo de cancelamento inválido');
    return this.employeesService.cancelSettlement(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }

  @Get('access-options')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  getAccessOptions(
    @Req() req: any,
    @Query('email') email?: string,
    @Query('excludeEmployeeId') excludeEmployeeId?: string,
  ) {
    return this.employeesService.getAccessOptions(
      req.tenant.id,
      req.tenant.role,
      email || null,
      excludeEmployeeId || null,
    );
  }

  @Get()
  @RequirePermissions(Permissions.EMPLOYEES_VIEW)
  listEmployees(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listEmployeesQuerySchema, query, 'Filtros inválidos');
    const canViewCompensation = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.employeesService.listEmployees(req.tenant.id, req.store.id, parsed as any, canViewCompensation);
  }

  @Post()
  @RequirePermissions(Permissions.EMPLOYEES_MANAGE)
  createEmployee(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createEmployeeSchema, body, 'Dados do funcionário inválidos');
    const canManageComp = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.employeesService.createEmployee(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed as any,
      canManageComp,
      req.tenant.role,
    );
  }

  @Get(':id')
  @RequirePermissions(Permissions.EMPLOYEES_VIEW)
  getEmployee(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const canViewCompensation = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.employeesService.getEmployeeDetail(req.tenant.id, req.store.id, id, canViewCompensation);
  }

  @Patch(':id')
  @RequirePermissions(Permissions.EMPLOYEES_MANAGE)
  updateEmployee(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(updateEmployeeSchema, body, 'Dados de atualização inválidos');
    return this.employeesService.updateEmployee(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      parsed as any,
      req.tenant.role,
    );
  }

  @Post(':id/access/invite')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  inviteEmployeeAccess(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(inviteEmployeeAccessSchema, body, 'Dados de convite inválidos');
    return this.employeesService.inviteEmployeeAccess(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
      parsed as any,
    );
  }

  @Delete(':id/access/invitation')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  revokeEmployeeInvitation(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.employeesService.revokeEmployeeInvitation(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
    );
  }

  @Post(':id/access/link')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  linkEmployeeAccess(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(linkEmployeeAccessSchema, body, 'Dados de vinculação inválidos');
    return this.employeesService.linkEmployeeAccess(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
      parsed as any,
    );
  }

  @Delete(':id/access/link')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  unlinkEmployeeAccess(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.employeesService.unlinkEmployeeAccess(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
    );
  }

  @Patch(':id/access')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  updateEmployeeAccess(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(updateEmployeeAccessSchema, body, 'Dados de acesso inválidos');
    return this.employeesService.updateEmployeeAccess(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
      parsed as any,
    );
  }

  @Post(':id/access/revoke')
  @RequirePermissions(Permissions.TENANT_MEMBERS_MANAGE)
  revokeEmployeeAccess(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.employeesService.revokeEmployeeAccess(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
    );
  }

  @Post(':id/offboard')
  @RequirePermissions(Permissions.EMPLOYEES_MANAGE)
  offboardEmployee(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(offboardEmployeeSchema, body, 'Dados de desligamento inválidos');
    return this.employeesService.offboardEmployee(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant.role,
      parsed as any,
    );
  }

  @Post(':id/compensation-rules')
  @RequirePermissions(Permissions.EMPLOYEES_SETTLEMENTS_APPROVE)
  createCompensationRule(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(createCompensationRuleSchema, body, 'Dados da regra salarial inválidos');
    return this.employeesService.createCompensationRule(req.tenant.id, req.store.id, id, req.user.id, parsed as any);
  }
}
