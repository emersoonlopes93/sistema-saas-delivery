import { Module } from '@nestjs/common';
import { DeliveryAreasController, DeliveryPointRateGuard } from './delivery-areas.controller.js';
import { DeliveryAreasService } from './delivery-areas.service.js';
@Module({controllers:[DeliveryAreasController],providers:[DeliveryAreasService,DeliveryPointRateGuard]})
export class DeliveryAreasModule {}
