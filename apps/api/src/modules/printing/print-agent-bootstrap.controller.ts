import { Controller, Get, Header } from '@nestjs/common';
import { PrintingService } from './printing.service.js';

@Controller('print-agent')
export class PrintAgentBootstrapController {
  constructor(private readonly printing: PrintingService) {}

  @Get('config')
  @Header('Cache-Control', 'no-store, max-age=0')
  getConfig() {
    return this.printing.getAgentBootstrapConfig();
  }
}
