import { BadRequestException, Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { replaceOperatingScheduleSchema, setOperatingStatusSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { OperatingHoursService } from './operating-hours.service.js';

@Controller('operating-hours')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard)
@RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
export class OperatingHoursController {
  constructor(private readonly operatingHours: OperatingHoursService) {}

  @Get()
  get(@Req() req: any) {
    return this.operatingHours.getConfiguration(req.tenant.id, req.store.id);
  }

  @Put('schedule')
  replace(@Req() req: any, @Body() body: unknown) {
    const parsed = replaceOperatingScheduleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Configuração de horários inválida');
    return this.operatingHours.replaceSchedule(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Put('status')
  status(@Req() req: any, @Body() body: unknown) {
    const parsed = setOperatingStatusSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Estado operacional inválido');
    return this.operatingHours.setStatus(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }
}
