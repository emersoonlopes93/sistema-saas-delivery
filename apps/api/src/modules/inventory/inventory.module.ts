import { ProductionController } from './production.controller.js';
import { ProductionService } from './production.service.js';
import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';
import { AdvancedRecipesController } from './advanced-recipes.controller.js';
import { AdvancedRecipesService } from './advanced-recipes.service.js';
import { SuppliersController } from './suppliers.controller.js';
import { SuppliersService } from './suppliers.service.js';
import { PurchasesController } from './purchases.controller.js';
import { PurchasesService } from './purchases.service.js';
import { ReplenishmentController } from './replenishment.controller.js';
import { ReplenishmentService } from './replenishment.service.js';
import { PricingController } from './pricing.controller.js';
import { PricingService } from './pricing.service.js';
import { PricingCostEngineService } from './pricing-cost-engine.service.js';

@Module({
  controllers: [
    ProductionController,
    SuppliersController,
    PurchasesController,
    ReplenishmentController,
    PricingController,
    InventoryController,
    AdvancedRecipesController,
  ],
  providers: [
    ProductionService,
    SuppliersService,
    PurchasesService,
    ReplenishmentService,
    PricingCostEngineService,
    PricingService,
    InventoryService,
    AdvancedRecipesService,
  ],
  exports: [
    InventoryService,
    SuppliersService,
    PurchasesService,
    ReplenishmentService,
    PricingCostEngineService,
    PricingService,
  ],
})
export class InventoryModule {}

