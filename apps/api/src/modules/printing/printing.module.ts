import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { PrintAgentBootstrapController } from './print-agent-bootstrap.controller.js';
import { PrintAgentController } from './print-agent.controller.js';
import { PrintAgentGuard } from './print-agent.guard.js';
import { PrintingController } from './printing.controller.js';
import { PrintingService } from './printing.service.js';

@Module({
  imports: [EntitlementsModule],
  controllers: [PrintingController, PrintAgentController, PrintAgentBootstrapController],
  providers: [PrintingService, PrintAgentGuard],
  exports: [PrintingService],
})
export class PrintingModule {}
