import { Module } from '@nestjs/common';
import { createDefaultGeocodingProvider, GEOCODING_PROVIDER } from '../orders/geocoding.provider.js';
import { OnboardingController, OnboardingGeoRateGuard } from './onboarding.controller.js';
import { OnboardingService } from './onboarding.service.js';

@Module({
  controllers: [OnboardingController],
  providers: [
    OnboardingService,
    OnboardingGeoRateGuard,
    { provide: GEOCODING_PROVIDER, useFactory: () => createDefaultGeocodingProvider() },
  ],
  exports: [OnboardingService],
})
export class OnboardingModule {}
