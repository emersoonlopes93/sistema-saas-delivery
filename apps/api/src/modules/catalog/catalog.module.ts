import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { PublicCatalogController } from './public-catalog.controller.js';
import { PublicCatalogService } from './public-catalog.service.js';

@Module({
  imports: [EntitlementsModule, StoresModule],
  controllers: [CatalogController, PublicCatalogController],
  providers: [CatalogService, PublicCatalogService],
  exports: [CatalogService, PublicCatalogService],
})
export class CatalogModule {}
