import { Module } from '@nestjs/common';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { SupportController, TenantBillingController } from './support.controller.js';
import { SupportService } from './support.service.js';

@Module({
  imports: [PlatformAdminModule],
  controllers: [SupportController, TenantBillingController],
  providers: [SupportService],
  exports: [SupportService],
})
export class SupportModule {}
