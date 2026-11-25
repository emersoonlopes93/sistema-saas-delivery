import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller.js';
import { FinanceCenterController } from './finance-center.controller.js';
import { FinanceLedgerService } from './finance-ledger.service.js';
import { FinanceRoutingService } from './finance-routing.service.js';
import { FinanceService } from './finance.service.js';
import { MarketplaceStatementsService } from './marketplace-statements.service.js';
import { OrderProjectionAndProfitabilityService } from './order-projection-and-profitability.service.js';

@Module({
  controllers: [FinanceController, FinanceCenterController],
  providers: [
    FinanceService,
    MarketplaceStatementsService,
    FinanceLedgerService,
    FinanceRoutingService,
    OrderProjectionAndProfitabilityService,
  ],
  exports: [
    FinanceService,
    MarketplaceStatementsService,
    FinanceLedgerService,
    FinanceRoutingService,
    OrderProjectionAndProfitabilityService,
  ],
})
export class FinanceModule {}

