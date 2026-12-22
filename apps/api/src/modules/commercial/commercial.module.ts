import { Module } from '@nestjs/common';
import { PublicCommercialController } from './public-commercial.controller.js';
import { PublicCommercialService } from './public-commercial.service.js';

@Module({
  controllers: [PublicCommercialController],
  providers: [PublicCommercialService],
})
export class CommercialModule {}
