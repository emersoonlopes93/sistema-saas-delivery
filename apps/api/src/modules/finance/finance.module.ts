import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { MarketplaceStatementsService } from './marketplace-statements.service.js';

@Module({
  controllers: [FinanceController],
  providers: [FinanceService, MarketplaceStatementsService],
  exports: [FinanceService, MarketplaceStatementsService],
})
export class FinanceModule {}

