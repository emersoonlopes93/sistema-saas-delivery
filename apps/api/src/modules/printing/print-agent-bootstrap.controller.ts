import { BadRequestException, Body, Controller, Get, Header, Post } from '@nestjs/common';
import { exchangeAndroidAgentPairingSchema } from '@saas/contracts';
import { PrintingService } from './printing.service.js';

@Controller('print-agent')
export class PrintAgentBootstrapController {
  constructor(private readonly printing: PrintingService) {}

  @Get('config')
  @Header('Cache-Control', 'no-store, max-age=0')
  getConfig() {
    return this.printing.getAgentBootstrapConfig();
  }

  @Post('pairing/exchange')
  @Header('Cache-Control', 'no-store, max-age=0')
  exchangePairing(@Body() body: unknown) {
    const parsed = exchangeAndroidAgentPairingSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Código de pareamento inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.exchangeAndroidAgentPairing(parsed.data);
  }
}
