import { Module } from '@nestjs/common';
import { OperatingHoursController } from './operating-hours.controller.js';
import { OperatingHoursService } from './operating-hours.service.js';

@Module({
  controllers: [OperatingHoursController],
  providers: [OperatingHoursService],
  exports: [OperatingHoursService],
})
export class OperatingHoursModule {}
