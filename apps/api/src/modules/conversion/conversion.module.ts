import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { ConversionController } from './conversion.controller.js';
import { ConversionService } from './conversion.service.js';
import { PublicConversionController, PublicConversionRateGuard } from './public-conversion.controller.js';

@Module({
  imports: [CatalogModule, EntitlementsModule],
  controllers: [ConversionController, PublicConversionController],
  providers: [ConversionService, PublicConversionRateGuard],
  exports: [ConversionService],
})
export class ConversionModule {}
