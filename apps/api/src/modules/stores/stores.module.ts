import { Module } from '@nestjs/common';
import { StoresController } from './stores.controller.js';
import { StoresService } from './stores.service.js';
import { BrandingService } from './branding.service.js';

@Module({
  controllers: [StoresController],
  providers: [StoresService, BrandingService],
  exports: [StoresService, BrandingService],
})
export class StoresModule {}
