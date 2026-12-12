import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';
import { AdvancedRecipesController } from './advanced-recipes.controller.js';
import { AdvancedRecipesService } from './advanced-recipes.service.js';

@Module({
  controllers: [InventoryController, AdvancedRecipesController],
  providers: [InventoryService, AdvancedRecipesService],
  exports: [InventoryService],
})
export class InventoryModule {}

