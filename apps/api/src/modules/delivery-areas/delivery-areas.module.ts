import { Module } from '@nestjs/common';
import { createDefaultGeocodingProvider, GEOCODING_PROVIDER } from '../orders/geocoding.provider.js';
import { DeliveryAreasController, DeliveryPointRateGuard } from './delivery-areas.controller.js';
import { DeliveryAreasService } from './delivery-areas.service.js';

@Module({
  controllers: [DeliveryAreasController],
  providers: [
    DeliveryAreasService,
    DeliveryPointRateGuard,
    { provide: GEOCODING_PROVIDER, useFactory: () => createDefaultGeocodingProvider() },
  ],
  exports: [DeliveryAreasService],
})
export class DeliveryAreasModule {}
