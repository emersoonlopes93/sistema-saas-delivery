import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { CombosController } from './combos.controller.js';
import { CombosService } from './combos.service.js';
import { PizzasService } from './pizzas.service.js';
import { PizzasController } from './pizzas.controller.js';
import { CommercialScopeService } from './commercial-scope.js';
import { LabelsController } from './labels.controller.js';
import { LabelsService } from './labels.service.js';
import { PublicCatalogController } from './public-catalog.controller.js';
import { PublicCatalogService } from './public-catalog.service.js';
import { ShowcasesController } from './showcases.controller.js';
import { ShowcasesService } from './showcases.service.js';

@Module({
  imports: [EntitlementsModule, StoresModule],
  controllers: [CatalogController, CombosController, PizzasController, ShowcasesController, LabelsController, PublicCatalogController],
  providers: [CatalogService, CommercialScopeService, CombosService, PizzasService, LabelsService, ShowcasesService, PublicCatalogService],
  exports: [CatalogService, CommercialScopeService, CombosService, PizzasService, LabelsService, ShowcasesService, PublicCatalogService],
})
export class CatalogModule {}
