import { ProductionController } from './production.controller.js';
import { ProductionService } from './production.service.js';
import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';
import { AdvancedRecipesController } from './advanced-recipes.controller.js';
import { AdvancedRecipesService } from './advanced-recipes.service.js';

@Module({
  controllers: [ProductionController, InventoryController, AdvancedRecipesController],
  providers: [ProductionService, InventoryService, AdvancedRecipesService],
  exports: [InventoryService],
})
export class InventoryModule {}

