import { Injectable } from '@nestjs/common';
import type { StructuredDeliveryAddress } from '@saas/contracts';

export const GEOCODING_PROVIDER = 'GEOCODING_PROVIDER';

export type GeocodePrecision = 'rooftop' | 'range_interpolated' | 'geometric_center';

export type GeocodingResolution =
  | {
      status: 'resolved';
      coordinates: { longitude: number; latitude: number };
      provider: string;
      precision: GeocodePrecision;
    }
  | { status: 'not_found' | 'insufficient_precision' }
  | { status: 'unavailable' };

export interface GeocodingProvider {
  isAvailable(): boolean;
  resolveAddress(
    address: StructuredDeliveryAddress,
    scope: { tenantId: string; storeId: string },
  ): Promise<GeocodingResolution>;
}

/**
 * Default commercial provider until 03C.5B contracts an external geocoder.
 * Blocks geographic approval safely instead of guessing or using CEP-only coordinates.
 */
@Injectable()
export class UnconfiguredGeocodingProvider implements GeocodingProvider {
  isAvailable(): boolean {
    return false;
  }

  async resolveAddress(): Promise<GeocodingResolution> {
    return { status: 'unavailable' };
  }
}

/**
 * Deterministic local test adapter used exclusively in disposable local test harnesses.
 * Never makes network calls and is disabled in production.
 */
@Injectable()
export class DeterministicHarnessGeocodingProvider implements GeocodingProvider {
  isAvailable(): boolean {
    return (
      process.env.NODE_ENV !== 'production' &&
      process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER === '1' &&
      process.env.GEO_HARNESS_GEOCODER_OFFLINE !== '1'
    );
  }

  async resolveAddress(address: StructuredDeliveryAddress): Promise<GeocodingResolution> {
    if (!this.isAvailable()) {
      return { status: 'unavailable' };
    }

    const street = address.street.trim().toLowerCase();
    const neighborhood = address.neighborhood.trim().toLowerCase();
    const zip = address.zipCode.replace(/\D/g, '');

    if (street.includes('indisponivel') || street.includes('falha-geocoder')) {
      return { status: 'unavailable' };
    }
    if (street.includes('inexistente') || street.includes('nao-encontrada')) {
      return { status: 'not_found' };
    }
    if (street.includes('apenas-cep') || street.includes('cep-only')) {
      return { status: 'insufficient_precision' };
    }

    // Exact boundary test point on polygon [-46.65,-23.56] -> [-46.63,-23.54]
    if (street.includes('fronteira') || street.includes('limite')) {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.63, latitude: -23.55 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Exclusion area test point
    if (street.includes('bloqueada') || street.includes('exclusao') || neighborhood.includes('bloqueado')) {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.642, latitude: -23.552 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Outside coverage test point
    if (street.includes('fora') || street.includes('distante') || zip === '99999000') {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.85, latitude: -23.75 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Secondary / outer band test point
    if (street.includes('secundaria') || street.includes('faixa-2') || zip === '01311000') {
      return {
        status: 'resolved',
        coordinates: { longitude: -46.625, latitude: -23.55 },
        provider: 'local-deterministic-harness',
        precision: 'rooftop',
      };
    }

    // Default central covered point (inside [-46.65,-23.56]..[-46.63,-23.54])
    return {
      status: 'resolved',
      coordinates: { longitude: -46.64, latitude: -23.55 },
      provider: 'local-deterministic-harness',
      precision: 'rooftop',
    };
  }
}

export function createDefaultGeocodingProvider(): GeocodingProvider {
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER === '1'
  ) {
    return new DeterministicHarnessGeocodingProvider();
  }
  return new UnconfiguredGeocodingProvider();
}

