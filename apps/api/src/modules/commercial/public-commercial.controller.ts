import { Controller, Get, Header } from '@nestjs/common';
import { PublicCommercialService } from './public-commercial.service.js';

@Controller('public/commercial')
export class PublicCommercialController {
  constructor(private readonly commercial: PublicCommercialService) {}

  @Get('plans')
  @Header('Cache-Control', 'no-store')
  plans() {
    return this.commercial.list();
  }
}
